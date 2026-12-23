"""Fixed, device-only bridge to the existing Aviato Reader API over loopback."""
import hmac
import http.client
import json
from pathlib import Path
import re


TOKEN = Path(__file__).resolve().parents[1] / ".reader-token"
GET = {"/api/me", "/api/revision/due", "/api/daily?mode=5", "/api/daily?mode=15", "/api/daily?mode=deep", "/api/scout",
       "/api/daily/book?mode=5", "/api/daily/book?mode=15", "/api/daily/book?mode=deep", "/api/koreader/today"}
POST = {"/api/ask", "/api/claude", "/api/notes", "/api/cards", "/api/koreader/memory", "/api/koreader/library",
        "/api/koreader/capture", "/api/koreader/section"}


def paired(handler, cfg):
    # The Kindle proves itself with the dashboard key, which only it holds.
    key = cfg.get("device_key")
    if not key or not hmac.compare_digest((handler.headers.get("access-token") or "").encode(), key.encode()):
        return False
    # Optional extra locks in config.json: the Kindle's address and this server's.
    if cfg.get("reader_ip") and handler.client_address[0] != cfg["reader_ip"]:
        return False
    return not cfg.get("studio_ip") or handler.connection.getsockname()[0] == cfg["studio_ip"]


def forward(data, timeout=40):
    if not isinstance(data, dict):
        raise ValueError
    path = data.get("path")
    if not isinstance(path, str):
        raise ValueError
    if path in GET:
        method, body = "GET", None
    elif path in POST or re.fullmatch(r"/api/revision/[1-9][0-9]{0,12}/review", path):
        method = "POST"
        if not isinstance(data.get("body"), dict):
            raise ValueError
        body = json.dumps(data["body"], ensure_ascii=False).encode()
    else:
        raise ValueError
    token = TOKEN.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,80}", token):
        raise OSError
    connection = http.client.HTTPConnection("127.0.0.1", 8080, timeout=timeout)
    try:
        connection.request(method, path, body, {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = connection.getresponse()
        raw = response.read(512001)
        if len(raw) > 512000 or response.status not in (200, 201, 202, 400, 401, 403, 404, 409, 429, 503):
            raise OSError
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise OSError
        return parsed, response.status
    finally:
        connection.close()


def handle(handler, cfg, query):
    if not paired(handler, cfg):
        return handler.send({"error": "Private reader only."}, code=403)
    try:
        size = int(handler.headers.get("Content-Length", 0))
        if query or not 0 < size <= 98304 or handler.headers.get_content_type() != "application/json":
            raise ValueError
        handler.connection.settimeout(10)
        raw = handler.rfile.read(size)
        if len(raw) != size:
            raise ValueError
        result, status = forward(json.loads(raw.decode()))
    except (ValueError, RecursionError):
        result, status = {"error": "Please check the reader request."}, 400
    except (OSError, http.client.HTTPException):
        result, status = {"error": "Aviato Reader is unavailable. Please try again."}, 503
    try:
        handler.send(result, code=status)
    except OSError:
        pass  # A tap can close the progress dialog and cancel this request.
