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

Get this folder onto the Pi: for the first test a copy is enough
(`scp -r migros-mcp-pi <user>@<pi>:`). For nightly updates the Pi needs a
checkout instead, see [Nightly updates](#nightly-updates).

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

## Telegram bot

`bot/` is a small Telegram bot for the same Migros account: write to it like
to a person ("Was ist im Warenkorb?", "Leg 2 Liter Milch dazu"). It runs as a
third container in this stack.

```
Telegram → bot (polls Telegram, no open port) → Claude API (Sonnet)
                                              ↕ tool calls
                                   http://migros-mcp:8000/mcp (inside Docker)
```

- **Only listed users.** `TELEGRAM_ALLOWED_USERS` holds the numeric Telegram
  ids; messages from anyone else get no answer at all.
- **Claude** (`claude-sonnet-5-5`, effort `medium`; change with `CLAUDE_MODEL`,
  `CLAUDE_EFFORT`) gets the 24 migros-mcp tools and runs them in a loop until
  it can answer. Server-side refusal fallback is on. The system prompt asks
  for phone-friendly plain text: one item per line, no Markdown, which
  Telegram would show as raw asterisks.
- **Memory per chat** while you write; after 2 hours of quiet, or with `/neu`,
  a new conversation starts. Conversations are not written to disk, and the
  log holds no message content.
- **Reminders.** "Erinnere mich Freitag um 18 Uhr, die Lieferung zu
  bestellen": Claude has three more tools, `set_reminder`, `list_reminders`
  and `delete_reminder`. A reminder is once, daily or weekly, in Zurich time
  (a weekly 18:00 stays at 18:00 across the DST switch), and lives in
  `reminders.json` on the `bot-data` volume. When it is due the bot sends it
  and then runs a turn that helps right away: for a delivery, what is in the
  basket and the checkout link. Missed while the Pi was off: sent once, late,
  on the next start. Each message carries the current time as its own text
  block, so the system prompt and the tool list stay identical for caching.
- **Product cards and lists.** When Claude presents products, or the basket,
  an order or a receipt, it calls the bot's own `show_products` tool. Up to 5
  products become cards: one message each, a photo with name, price, a short
  note and the Migros link. The picture is the `image` that
  `get_product_details` returns since migros-mcp 0.6.0; without one, or if
  Telegram can't fetch it, the card is text only. More products become a
  list (up to 50): title, quantities, prices, grouped by category,
  total at the end. That text list goes out at once, with a hint; then the
  bot draws the list as a picture in the background (`listimage.mjs`,
  sharp; 2 s and more on the Pi), so Claude's answer doesn't wait for it:
  per row a small product image, quantity, name, note and price; 12 rows
  per picture so Telegram doesn't shrink it, several pictures as an album.
  The hint goes away when the picture is there, or when drawing fails.
  Images come only from image.migros.ch.
- It reaches migros-mcp inside the Docker network, past Cloudflare: the
  sign-in protects the public hostname, not the internal one.
- It never orders or pays (migros-mcp can't). Basket changes only on request.

Commands (also in Telegram's command menu), answered without Claude, so they
work when Claude or Migros don't:

| Command | |
|---|---|
| `/status` | The Pi (RAM, CPU load, temperature, disk, uptime), migros-mcp and the tunnel, the bot's memory, the last update and the next reminder |
| `/update` | Runs the nightly update now and reports the result (below) |
| `/neu` | Starts a new conversation |

Setup: create the bot with @BotFather (`/newbot`), get your id from
@userinfobot, put `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS` and
`CLAUDE_API_TOKEN` into `.env`, then `docker compose up -d --build`. Write
`/start` to the bot once.

Tests: `cd bot && npm test` (reminder times and storage, `/status`, product cards and list pictures).

## Nightly updates

Versions are pinned (`package.json`, lockfile, image tags). Renovate opens a
pull request for every new version of migros-mcp, supergateway, node or
cloudflared. Nothing reaches the Pi before such a PR is reviewed and merged:
this container holds the Migros password, so an update is new third-party
code with access to the account.

On the Pi, a systemd timer runs `scripts/update.sh` around 04:00:

1. `git fetch` main. If nothing in this folder changed since the last
   version that ran healthy (`control/deployed`), stop.
2. Fast-forward and `docker compose up -d --build`.
3. Wait for the health check and run `scripts/smoke.sh`. If the build or
   that fails, go back to the last healthy commit and rebuild it. The next
   night tries again; a broken update never counts as done.

Every run leaves its outcome in `control/last-update.json` (`/status` shows
it). A nightly run that updated, rolled back or failed also tells every
allowed user in Telegram; a night with nothing new stays quiet.

**`/update` in Telegram** runs the same thing now. The bot can't start
anything on the Pi itself: it drops `control/update-request` (holding the
chat id) into the folder it shares with the Pi, the systemd path unit
`migros-mcp-update.path` sees the file and starts the update service, and
`update.sh` answers in `control/update-result.json`. The bot reports that to
the chat, also after the update restarted the bot.

The Pi keeps only this folder: a partial clone (`--filter=blob:none`, no file
contents of other folders are ever downloaded) with a sparse checkout of
`/migros-mcp-pi/` alone. About 1 MB instead of the whole repository.

### Set up

Read access to the private repository through a read-only deploy key:

```bash
ssh-keygen -t ed25519 -N "" -C "pi-docker migros-mcp" -f ~/.ssh/experiments_deploy
cat ~/.ssh/experiments_deploy.pub
# GitHub → experiments → Settings → Deploy keys → Add, read-only
cat >> ~/.ssh/config <<'CFG'
Host github-experiments
  HostName github.com
  User git
  IdentityFile ~/.ssh/experiments_deploy
  IdentitiesOnly yes
CFG
```

Clone only this folder and move the stack over. The project name is fixed in
`docker-compose.yml`, so the volume with the Migros login stays:

```bash
git clone --filter=blob:none --no-checkout --branch main \
  github-experiments:sebastianzillessen/experiments.git ~/experiments
cd ~/experiments
git sparse-checkout set --no-cone '/migros-mcp-pi/'
git checkout main

cp ~/migros-mcp-pi/.env ~/experiments/migros-mcp-pi/.env
chmod 600 ~/experiments/migros-mcp-pi/.env
cd ~/experiments/migros-mcp-pi
docker compose up -d --build
./scripts/smoke.sh
rm -rf ~/migros-mcp-pi
```

Timer (a user unit; linger keeps it running without a login):

```bash
sudo loginctl enable-linger $USER
mkdir -p ~/.config/systemd/user
cp ~/experiments/migros-mcp-pi/systemd/migros-mcp-update.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now migros-mcp-update.timer migros-mcp-update.path
systemctl --user list-timers migros-mcp-update.timer
```

`control/` is shared with the bot container, which runs as uid 1000, the
first user on Raspberry Pi OS. It must belong to you, not to root: if Docker
created it first (bind mounts create missing folders as root),
`sudo chown -R $USER: ~/experiments/migros-mcp-pi/control`. `update.sh`
creates it with the right owner before it starts the stack.

Run it once by hand and read what it did:

```bash
systemctl --user start migros-mcp-update.service
journalctl --user -u migros-mcp-update.service -n 20
```

## Run

| | |
|---|---|
| Logs | `docker compose logs -f` (the bridge itself is silent) |
| Sign out of Migros | `docker compose down`, `docker volume rm migros-mcp-pi_migros-data`, `docker compose up -d` |
| Update by hand | `/update` in Telegram, or `systemctl --user start migros-mcp-update.service` (the timer does this nightly) |
| Debugging | temporarily change `--logLevel none` to `info` in the `Dockerfile`. It logs personal data: switch it back. |

**Memory**: the bridge needs about 130 MB and each open Claude session one
migros-mcp process of about 95 MB, closed after 10 idle minutes (the bot
closes its session after every message). Caps: 512 MB migros-mcp, 256 MB bot
(drawing a list picture takes about 100 MB for a moment), 128 MB cloudflared,
which fits a Pi 3 with 1 GB. The caps only work with
`cgroup_enable=memory cgroup_memory=1` in `/boot/firmware/cmdline.txt`.
