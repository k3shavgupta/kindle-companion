#!/usr/bin/env python3
# Claude bridge for Aviato Reader.
#
# Runs on the Aviato host (not in Docker) as a systemd user service, so the
# Claude CLI keeps using the host's own claude.ai login and the image stays
# unchanged. The reader container (host network) calls it on 127.0.0.1.
#
#   POST /v1/chat   {"model","system","user","max_tokens","effort","timeout_s","mode","max_turns"}
#                   mode "chat"  = no tools at all (default)
#                   mode "agent" = WebSearch + WebFetch only, nothing that runs code or touches files
#   GET  /health    {"ok","version","logged_in"}
#
# Every request needs "Authorization: Bearer $CLAUDE_BRIDGE_TOKEN".
# Prompt text is never logged; only model, mode, time, tokens and status.
import hmac
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ.get("CLAUDE_BRIDGE_TOKEN", "")
HOST = "127.0.0.1"  # never the LAN: only processes on Aviato can reach it
PORT = int(os.environ.get("CLAUDE_BRIDGE_PORT", "8091"))
MAX_AT_ONCE = int(os.environ.get("CLAUDE_BRIDGE_MAX", "2"))  # each CLI process is ~250 MB; Aviato is tight on RAM
CLAUDE = os.environ.get("CLAUDE_BIN") or shutil.which("claude") or os.path.expanduser("~/.local/bin/claude")
# Empty working dir: no CLAUDE.md, no project settings, nothing for file tools to see
WORKDIR = os.environ.get("CLAUDE_BRIDGE_WORKDIR", os.path.expanduser("~/.cache/claude-bridge/empty"))
MAX_BODY = 2 * 1024 * 1024
ALLOWED_MODELS = {"haiku", "sonnet", "opus"}  # CLI aliases; full ids starting "claude-" are allowed too
ALLOWED_EFFORT = {"low", "medium", "high"}

slots = threading.BoundedSemaphore(MAX_AT_ONCE)
_health = {"at": 0.0, "value": None}


def log(**fields):
    fields["t"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    print(json.dumps(fields), flush=True)


def base_args(model, system, effort):
    # Strip everything the reader does not need: no MCP servers, no user/project
    # settings (hooks, plugins), no skills, no saved session. This keeps each call
    # at ~600 tokens of overhead instead of tens of thousands.
    args = [
        CLAUDE, "-p",
        "--model", model,
        "--output-format", "json",
        "--no-session-persistence",
        "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
        "--setting-sources", "",
        "--disable-slash-commands",
        "--system-prompt", system,
    ]
    if effort:
        args += ["--effort", effort]
    return args


def classify(text):
    # The CLI reports plan limits as an error result, e.g. "5-hour limit reached ∙ resets 3pm"
    low = text.lower()
    if "limit" in low and ("reach" in low or "usage" in low or "resets" in low):
        return "rate_limit"
    if "login" in low or "authenticat" in low or "oauth" in low or "/login" in low:
        return "auth"
    if "overloaded" in low or "529" in low or "500" in low or "timeout" in low:
        return "server"
    return "cli"


def run_claude(req):
    model = str(req.get("model") or "sonnet")
    if model not in ALLOWED_MODELS and not model.startswith("claude-"):
        return 400, {"error": f"unknown model {model}", "kind": "bad_request", "retryable": False}
    effort = req.get("effort") or ""
    if effort and effort not in ALLOWED_EFFORT:
        return 400, {"error": "bad effort", "kind": "bad_request", "retryable": False}
    mode = req.get("mode") or "chat"
    system = str(req.get("system") or "")
    user = str(req.get("user") or "")
    if not user:
        return 400, {"error": "empty prompt", "kind": "bad_request", "retryable": False}
    timeout_s = max(10, min(int(req.get("timeout_s") or 170), 900))

    args = base_args(model, system, effort)
    if mode == "agent":
        # Read-only web research. No Bash, no file tools, no MCP.
        turns = max(2, min(int(req.get("max_turns") or 12), 40))
        args += ["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch", "--max-turns", str(turns)]
    else:
        args += ["--tools", ""]

    env = dict(os.environ)
    env.pop("CLAUDE_BRIDGE_TOKEN", None)  # the CLI has no use for it
    # The CLI counts the model's hidden reasoning toward this cap, so a tight cap
    # (e.g. 400 for a 40-word story) fails the call. Prompts already set the answer
    # length; this cap is only a runaway guard.
    max_tokens = int(req.get("max_tokens") or 0)
    if max_tokens > 0:
        env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] = str(max(4096, min(max_tokens * 4, 32000)))

    os.makedirs(WORKDIR, exist_ok=True)
    started = time.time()
    # New session so a timeout kills the CLI and anything it spawned
    proc = subprocess.Popen(args, cwd=WORKDIR, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, start_new_session=True)
    try:
        out, err = proc.communicate(user.encode("utf-8"), timeout=timeout_s)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.communicate()
        log(model=model, mode=mode, status="timeout", ms=int((time.time() - started) * 1000))
        return 504, {"error": "Claude took too long", "kind": "timeout", "retryable": False}

    ms = int((time.time() - started) * 1000)
    try:
        data = json.loads(out.decode("utf-8", "replace"))
    except ValueError:
        brief = (err or out).decode("utf-8", "replace").strip().splitlines()
        brief = brief[-1][:200] if brief else f"exit {proc.returncode}"
        kind = classify(brief)
        log(model=model, mode=mode, status="cli_error", kind=kind, ms=ms, code=proc.returncode, brief=brief)
        return 502, {"error": brief, "kind": kind, "retryable": kind == "server"}

    text = str(data.get("result") or "").strip()
    usage = data.get("usage") or {}
    tokens_in = int(usage.get("input_tokens") or 0) + int(usage.get("cache_creation_input_tokens") or 0) + int(usage.get("cache_read_input_tokens") or 0)
    tokens_out = int(usage.get("output_tokens") or 0)
    if data.get("is_error") or data.get("subtype") not in (None, "success"):
        # error_max_turns still carries a partial answer; anything else is a failure
        kind = "max_turns" if data.get("subtype") == "error_max_turns" else classify(text)
        log(model=model, mode=mode, status="error", kind=kind, ms=ms, tin=tokens_in, tout=tokens_out)
        if kind == "max_turns" and text:
            return 200, {"text": text, "input_tokens": tokens_in, "output_tokens": tokens_out, "partial": True,
                         "turns": data.get("num_turns"), "cost_usd": data.get("total_cost_usd")}
        return 502, {"error": text[:200] or "Claude returned an error", "kind": kind, "retryable": kind == "server"}
    if mode != "agent" and int(data.get("num_turns") or 1) > 1:
        # With no tools, a second turn means the CLI hit the output cap and asked the
        # model to continue; "result" then holds only the last turn (e.g. "The
        # explanation is complete."), not the answer. Never return that as an answer.
        log(model=model, mode=mode, status="cut_off", ms=ms, tin=tokens_in, tout=tokens_out, turns=data.get("num_turns"))
        return 502, {"error": "answer was cut off", "kind": "server", "retryable": True}
    if not text:
        log(model=model, mode=mode, status="empty", ms=ms)
        return 502, {"error": "empty answer", "kind": "server", "retryable": True}
    log(model=model, mode=mode, status="ok", ms=ms, tin=tokens_in, tout=tokens_out, turns=data.get("num_turns"))
    return 200, {"text": text, "input_tokens": tokens_in, "output_tokens": tokens_out,
                 "turns": data.get("num_turns"), "cost_usd": data.get("total_cost_usd")}


def health():
    # `claude auth status` is cheap but not free; cache it for a minute
    if time.time() - _health["at"] < 60 and _health["value"]:
        return _health["value"]
    value = {"ok": False, "version": "", "logged_in": False}
    try:
        v = subprocess.run([CLAUDE, "--version"], capture_output=True, text=True, timeout=15)
        value["version"] = v.stdout.strip().split(" ")[0]
        s = subprocess.run([CLAUDE, "auth", "status"], capture_output=True, text=True, timeout=15, cwd=WORKDIR)
        st = json.loads(s.stdout or "{}")
        value["logged_in"] = bool(st.get("loggedIn"))
        value["plan"] = st.get("subscriptionType") or st.get("authMethod") or ""
        value["ok"] = value["logged_in"]
    except Exception as e:  # noqa: BLE001 - report, never crash the bridge
        value["detail"] = str(e)[:120]
    _health.update(at=time.time(), value=value)
    return value


class Handler(BaseHTTPRequestHandler):
    server_version = "claude-bridge/1"

    def log_message(self, *a):  # default access log would be noise
        pass

    def send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        got = self.headers.get("authorization", "")
        return bool(TOKEN) and hmac.compare_digest(got.encode(), f"Bearer {TOKEN}".encode())

    def do_GET(self):
        if not self.authorized():
            return self.send(401, {"error": "unauthorized"})
        if self.path == "/health":
            return self.send(200, health())
        self.send(404, {"error": "not found"})

    def do_POST(self):
        if not self.authorized():
            return self.send(401, {"error": "unauthorized"})
        if self.path != "/v1/chat":
            return self.send(404, {"error": "not found"})
        n = int(self.headers.get("content-length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self.send(413, {"error": "body too large or empty"})
        try:
            req = json.loads(self.rfile.read(n))
        except ValueError:
            return self.send(400, {"error": "invalid JSON"})
        # Wait for a free slot, but not forever: the caller has its own timeout
        if not slots.acquire(timeout=240):
            return self.send(503, {"error": "busy", "kind": "server", "retryable": True})
        try:
            code, obj = run_claude(req)
        finally:
            slots.release()
        self.send(code, obj)


def main():
    if not TOKEN or len(TOKEN) < 24:
        sys.exit("CLAUDE_BRIDGE_TOKEN must be set (24+ characters)")
    if not os.path.exists(CLAUDE):
        sys.exit(f"claude CLI not found at {CLAUDE}")
    os.makedirs(WORKDIR, exist_ok=True)
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    srv.daemon_threads = True
    log(status="listening", port=PORT, max=MAX_AT_ONCE, claude=CLAUDE)
    srv.serve_forever()


if __name__ == "__main__":
    main()
