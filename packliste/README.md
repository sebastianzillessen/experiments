# Packliste

A family packing list: keep one **template** of what the family owns, and every
**trip** gets its list generated from trip length, conditions (sun, rain, skiing,
…) and whether there is a washing machine. React + Vite + TypeScript, installable
as a PWA. The user interface is German; code and comments are English.

## Login and permissions

The Packliste uses **the same login as Salärli and the Familienplaner**: one
Supabase project, one account, sign-in by magic link or password. Whoever
already has an account for one of the other apps signs in here the same way.

Permissions are **per app and per family**. Everything of this app lives in
`pl_*` tables, so a role here says nothing about Salärli households or Planner
families. One account can be a member of several Packliste families, with its
own role in each:

| | Owner | Bearbeiten (editor) | Nur ansehen (viewer) |
|---|---|---|---|
| See template, trips, people | ✓ | ✓ | ✓ |
| Edit template, trips, people; tick items off | ✓ | ✓ | — |
| Invite by link, change roles, remove members, rename the family | ✓ | — | — |
| Leave the family | ✓ | ✓ | ✓ |

A family always keeps at least one owner. Invites are single-use links
(`…/packliste/?invite=<token>`) that carry the role; whoever opens one signs in
or registers and joins with that role. Under **Familie** you see every family of
your account with your role in it, switch between them and create new ones.

## Sync

The app stays local-first: data lives in `localStorage` and works offline. Each
family is synced as one JSON document (`pl_families.data`): pushed 1.5 s after a
change, pulled on open, on focus and every 30 s. The newer timestamp wins, on
the client and in `pl_save_family` on the server. Viewers never push, and the
client blocks their changes too (`src/cloud/readOnly.ts`).

Data from before the login (and from the old 6-digit sync code) stays on the
device. After signing in the app offers to take such a family over into the
account; it keeps its id, so a second device that shared it through the old code
sees the same family once it has been invited.

## Setup

```bash
npm install                          # at repo root (npm workspaces)
cp config.example.js public/config.js   # optional: Supabase URL + publishable key
npm run dev                          # http://localhost:5173/packliste/
```

Without `public/config.js` the app runs in **local mode**: a stand-in login and
no server. The Playwright suite uses that mode.

Production builds run through the repo-root `build.sh` (Cloudflare Pages), which
writes `config.js` from `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`. In the
Supabase dashboard, the Packliste URL (`https://<domain>/packliste/`) must be in
**Authentication → URL Configuration → Redirect URLs**, otherwise magic links
and invites end up on the site URL.

## Database

`supabase/migrations/` holds the `pl_*` schema: tables, row level security and
the RPCs the app calls (`pl_my_families`, `pl_get_family`, `pl_save_family`,
`pl_create_family`, `pl_family_members`, `pl_set_member_role`,
`pl_remove_member`, `pl_create_link_invite`, `pl_invite_info`,
`pl_accept_invite`). Tables are readable by members only; every write goes
through an RPC that checks the role.

`.github/workflows/packliste-supabase.yml` applies the migrations on push to
`main`. Because three apps share one database, every migration workflow pushes
from a combined history of all three migration folders.

## Tests

```bash
npm test                 # Playwright, Chromium + WebKit
npm run test:chromium
```

`tests/11-cloud-login.spec.ts` covers login, roles, invites, several families
per account and taking over local data against an in-memory Supabase stand-in
(`tests/fakeSupabase.ts`).
