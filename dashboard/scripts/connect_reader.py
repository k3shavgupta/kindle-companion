"""Connect the dashboard to Aviato Reader, so the AI tools work on the Kindle.

  python3 scripts/connect_reader.py 123456

123456 is a pairing PIN from Aviato Reader (Admin > Devices, or its "pair" command).
Both programs must run on this computer. The Kindle never sees the token."""
import json, os, re, sys, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOKEN = os.path.join(ROOT, ".reader-token")  # git ignores this file
READER = "http://127.0.0.1:8080"


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"\d{6}", sys.argv[1]):
        sys.exit(__doc__)
    body = json.dumps({"pin": sys.argv[1], "name": "Kindle dashboard"}).encode()
    request = urllib.request.Request(READER + "/api/pair", body, {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=10) as reply:
            token = json.load(reply)["token"]
    except urllib.error.HTTPError as e:
        sys.exit("That PIN did not work. PINs last 10 minutes: make a new one." if e.code == 401 else f"Aviato Reader said {e.code}.")
    except OSError:
        sys.exit(f"Aviato Reader is not running at {READER}. Start it first.")
    # Owner-only from the first byte
    with os.fdopen(os.open(TOKEN, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write(token + "\n")
    print("Connected. Restart KOReader, open the dashboard and tap AI Reader.")


if __name__ == "__main__":
    main()
