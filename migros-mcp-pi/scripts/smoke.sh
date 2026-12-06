#!/bin/sh
# Talks to the server on the Pi itself, past the tunnel and the login:
# health, MCP handshake, tool list and one product search.
set -eu
URL="${1:-http://127.0.0.1:8000}"
ACCEPT='application/json, text/event-stream'

echo "health: $(curl -fsS "$URL/healthz")"

HEADERS=$(mktemp)
trap 'rm -f "$HEADERS"' EXIT
curl -fsS -D "$HEADERS" -o /dev/null "$URL/mcp" \
  -H 'content-type: application/json' -H "accept: $ACCEPT" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
SESSION=$(grep -i '^mcp-session-id:' "$HEADERS" | cut -d' ' -f2 | tr -d '\r')
[ -n "$SESSION" ] || { echo "no session id"; exit 1; }

call() {
  curl -fsS "$URL/mcp" -H 'content-type: application/json' -H "accept: $ACCEPT" \
    -H "mcp-session-id: $SESSION" -d "$1"
}
call '{"jsonrpc":"2.0","method":"notifications/initialized"}' >/dev/null
echo "tools: $(call '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | grep -o '"name":"[a-z_]*"' | wc -l)"
echo "search 'Hafermilch': $(call '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_products","arguments":{"query":"Hafermilch"}}}' | grep -o 'numberOfProducts[^,]*' | head -1)"
