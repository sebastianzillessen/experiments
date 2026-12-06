# migros-mcp-pi

Runs [lewpgs/migros-mcp](https://github.com/lewpgs/migros-mcp) (Migros search,
basket, orders, receipts and Cumulus for Claude) on a Raspberry Pi, so Claude
on the web and on the phone can use it as a connector.

```
Claude (claude.ai, phone)
  → https://shopping.zillessen.dev/mcp
  → Cloudflare Access: sign-in, only allowed email addresses
  → Cloudflare Tunnel (outbound from the Pi, no open router port)
  → Pi: cloudflared → migros-mcp (supergateway + migros-mcp) → migros.ch
```

migros-mcp itself only speaks stdio, the way a desktop app starts it.
[supergateway](https://github.com/supercorp-ai/supergateway) turns that into
MCP over HTTP (Streamable HTTP). Both versions are pinned in `package.json`.

## Why a Pi at home

- Free, and nothing opens on the router: the tunnel connects out.
- The Migros login (`session.json`) stays on a Docker volume. Migros blocks
  sign-ins that come too often; a server that forgets its session would hit that.
- Migros sees a Swiss home connection, not a data centre.

## Security

- **The Migros password and the 2FA setup key only live in `.env` on the
  Pi.** Not in the repository (`.env` is ignored), not in Cloudflare.
- **Nobody reaches the server without the Cloudflare Access sign-in.** The
  Access application *Shopping MCP* lets in only the listed email addresses.
  Claude signs in through managed OAuth. The container port is bound to
  `127.0.0.1` on the Pi, for `scripts/smoke.sh` only.
- **The bridge log is off** (`--logLevel none`). At `info` it writes every
  message, including 2FA codes, orders and addresses.
- migros-mcp never orders or pays: `get_checkout_link` hands over a link.
- It is unofficial and uses the same addresses as the Migros website. It can
  break when Migros changes them.

## Setup

### 1. The Pi

Raspberry Pi 3 or newer with **Raspberry Pi OS Lite 64-bit**. cloudflared
has no 32-bit image for this version. A good SD card or a USB SSD helps, and so
does a proper 2.5 A power supply.

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER   # then log out and in again
```

Copy this folder onto the Pi, for example with `scp -r migros-mcp-pi pi@<pi>:`.
The repository is private, so `git clone` needs a token.

### 2. The tunnel (Cloudflare dashboard)

1. Zero Trust → **Networks → Tunnels → Create a tunnel** → *Cloudflared*,
   name it e.g. `pi-shopping`.
2. Choose **Docker** and copy the token (the long string after `--token`).
   It goes into `.env` as `TUNNEL_TOKEN`.
3. **Public hostname**: `shopping.zillessen.dev`, service **HTTP**,
   URL **`migros-mcp:8000`**. `migros-mcp` is the service name in
   `docker-compose.yml`: cloudflared reaches it inside the Docker network.

`shopping.zillessen.dev` first served a test server from the `experiments`
worker. The worker's custom domain has to go before the tunnel can take the
hostname. The Access application stays as it is: it protects the hostname,
whatever runs behind it.

### 3. Start

```bash
cd migros-mcp-pi
cp .env.example .env
nano .env                 # Migros email + password, optional 2FA key, tunnel token
docker compose up -d --build
docker compose ps         # both "running", migros-mcp "healthy" after a minute
./scripts/smoke.sh        # health, 24 tools, a product search
```

### 4. Claude

claude.ai → Settings → Connectors → custom connector
`https://shopping.zillessen.dev/mcp` (already there if it was set up for the
test server). Then ask, for example: *"What's in my Migros basket?"*

With 2FA and no `MIGROS_TOTP_SECRET`, Claude asks for the current 6-digit
code at the first sign-in. After that the saved session is used, until
Migros ends it.

## Run

| | |
|---|---|
| Logs | `docker compose logs -f` (the bridge itself is silent) |
| Sign out of Migros | `docker compose down`, `docker volume rm migros-mcp-pi_migros-data`, `docker compose up -d` |
| Update migros-mcp | raise the version in `package.json`, `npm install --package-lock-only`, then `docker compose up -d --build` |
| Debugging | temporarily change `--logLevel none` to `info` in the `Dockerfile`. It logs personal data: switch it back. |

**Memory**: the bridge needs about 130 MB and each open Claude session one
migros-mcp process of about 95 MB, closed after 10 idle minutes. Containers are
capped at 512 MB and 128 MB, which fits a Pi 3 with 1 GB.
