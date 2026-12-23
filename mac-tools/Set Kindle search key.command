#!/bin/zsh
# Saves your Tavily search key on the Kindle for KOReader's Web Browser.
# The key is typed here, hidden, and never shown or stored on the Mac.
set -eu
echo "Get a key from https://app.tavily.com"
read -rs "key?Paste your Tavily key (it stays hidden), then press Return: "
echo
# Only letters, numbers, - and _ are allowed, so nothing odd reaches the Kindle.
[[ "$key" =~ '^tvly-[A-Za-z0-9_-]+$' ]] || { echo "That does not look like a Tavily key (it starts with tvly-). Nothing saved."; exit 1; }

# Try one search first (uses 1 credit). The key goes in through stdin,
# so it never appears in the list of running commands.
code=$(printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -sS -m 25 -K - \
  -H 'Content-Type: application/json' -d '{"query":"test","max_results":1}' \
  -o /dev/null -w '%{http_code}' https://api.tavily.com/search) || { echo "Could not reach Tavily. Nothing saved."; exit 1; }
[[ "$code" == 200 ]] || { echo "Tavily did not accept the key (HTTP $code). Nothing saved."; exit 1; }

# Write to a temporary file first, so a dropped connection cannot leave half a key.
printf '%s\n' "$key" | ssh -o BatchMode=yes -o ConnectTimeout=8 kindle '
  f=/mnt/us/koreader/settings/webbrowser_tavily.key
  cat > "$f.tmp" && [ -s "$f.tmp" ] && mv "$f.tmp" "$f" && sync' \
  || { echo "Could not reach the Kindle. Open KOReader with Wi-Fi on, then run this again."; exit 1; }
echo "Saved. On the Kindle: top edge > menu > Exit > Restart KOReader."
