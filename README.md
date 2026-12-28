# KodeGate

[![tests](https://github.com/AnsariHacker07/kodegate/actions/workflows/test.yml/badge.svg)](https://github.com/AnsariHacker07/kodegate/actions/workflows/test.yml)
[![node](https://img.shields.io/badge/node-20.11%2B%20%7C%2022-3c873a)](package.json)
[![licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

A self-hosted WhatsApp OTP gateway: issue a one-time code over WhatsApp from your own number,
verify it from your own API, and keep every send, verify, key change and login in a tamper-evident
log. One process, a dashboard, no database server, and a core with no runtime dependencies of its
own (only the WhatsApp adapters pull packages).

```
npm install && npm run admin:create && npm start     →  http://localhost:3000
```

Built and maintained by **Mohammad Huzaif** ([AnsariHacker07](https://github.com/AnsariHacker07)).

![KodeGate overview](docs/screenshots/overview.png)

*Overview: sends and verifications, the last 14 days, and which WhatsApp numbers are online.*

## What it does

- **Multiple apps, one gateway.** Each app gets its own slug, message template, OTP rules, quota,
  webhook and IP allowlist.
- **Scoped API keys.** A key is `kg_` followed by a key id and a secret, stored as a peppered hash,
  carrying scopes (`otp:send`, `otp:verify`, `usage:read`), revocable and rotatable per app.
- **Codes that behave.** Configurable length (4-8), expiry, attempt cap, single use, resend
  cooldown, daily cap per phone, hourly quota per app, idempotency keys for safe retries.
- **Signed verification receipts.** A successful verify returns an HMAC-signed receipt your backend
  can check later instead of trusting a bare `ok`.
- **Signed webhooks.** `otp.sent` and `otp.verified` events with `X-KodeGate-Signature`, three
  delivery attempts. Webhook URLs must point at a public address: localhost, `.local`/`.internal`
  names and private, loopback or link-local IPs (including `169.254.169.254`) are refused, so an
  app cannot be pointed at your own network.
- **Sender alerts.** The gateway itself can post a signed `sender.banned` or `sender.disconnected`
  event to one alert URL (Settings → Sender alerts) when a linked number gets banned or drops and
  will not reconnect. Same `X-KodeGate-Signature` header, so your endpoint verifies it the same way.
- **Dashboard.** Server-rendered, no build step: overview with 14-day traffic, apps, keys, test
  console, a WhatsApp page that holds your linked numbers, its own link screen (QR or phone +
  code), activity log, settings, and API docs in four languages. Works on a phone.
- **Two-factor login.** TOTP with single-use recovery codes.
- **Audit log.** Append-only, hash-chained; `npm run audit:verify` proves it has not been edited.

![Apps and keys](docs/screenshots/apps.png)

*Apps and keys: one row per app, each with its own slug, keys and today's traffic.*

![App settings](docs/screenshots/app-settings.png)

*Per app: code length, expiry, code style, bold, one-click template presets with a live WhatsApp
preview, and **Send from** - automatic, random, or one specific linked number.*

## Delivery providers

| Provider | Use it when | Notes |
| --- | --- | --- |
| `baileys` | You want to send from a personal WhatsApp number | Unofficial. **Ban risk** - use a spare number |
| `cloud` | You have a Meta WhatsApp Business number | Official Cloud API, template message |
| `webhook` | You already run your own WhatsApp bridge | Signed POST, you own the transport |
| `console` | Local development and tests | Prints to stdout, returns `devCode` in development |

Switch provider on the **WhatsApp** page in the dashboard (the choice is saved), or set
`WHATSAPP_PROVIDER` in the environment as the default.

With `baileys`, press **Link WhatsApp** on the WhatsApp page (it reads **Link more WhatsApp** once a
number is linked) and connect in one of two ways:

- **Scan a QR** from the other phone: WhatsApp → Settings → Linked devices → Link a device.
- **Or link with a phone number**: type the number, get an 8-digit code, then enter it on that
  phone via WhatsApp → Linked devices → Link with phone number. Use this when the phone you are
  linking is the one in your hand.

Until a number is linked every OTP send is refused with `503 no_sender` instead of failing quietly.

> **Warning.** Baileys speaks the WhatsApp Web protocol as an unofficial client. That breaks
> WhatsApp's Terms of Service and can get the linked number banned, permanently. Keep a spare
> number for it, and prefer `cloud` for real traffic.

## Linked numbers

![WhatsApp numbers](docs/screenshots/whatsapp-pool.png)

*The pool: every linked number with its status, counters, hour/day caps, and Pause / Repair /
Unlink.*

![Link screen](docs/screenshots/link-screen.png)

*Linking has its own screen: scan the QR, or take an 8-digit code and type it on that phone.*

## Quick start

```bash
git clone https://github.com/AnsariHacker07/kodegate.git
cd kodegate
npm install
cp .env.example .env
sed -i "s|^MASTER_KEY=.*|MASTER_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")|" .env
npm run admin:create
npm start
```

The repository is public, so the clone needs no username, password or token.

KodeGate is **not published to npm** and will not be: `package.json` keeps `"private": true`, and
the name is used only for the local scripts above. Install it from this repository (clone, or the
Docker image you build from the `Dockerfile`).

Then open http://localhost:3000 and sign in with the admin you just created.

Or with Docker:

```bash
cp .env.example .env
# edit .env and put your own MASTER_KEY on the MASTER_KEY= line, plus ADMIN_PASSWORD
docker compose up -d
```

`MASTER_KEY` peppers OTP hashes, signs receipts and encrypts the TOTP secret. Losing it
invalidates live codes, sessions and receipts; leaking it defeats the at-rest protections. Keep it
in the environment, never in git.

## API quick reference

![API docs](docs/screenshots/api-docs.png)

*The docs page: send, verify, receipt check and usage in cURL, JavaScript, Node.js and Python, each
with a copy button.*



```bash
# send
curl -X POST http://localhost:3000/api/v1/otp/send \
  -H "Authorization: Bearer kg_replace_this_with_your_api_key" -H "Content-Type: application/json" \
  -d '{"phone":"+919876543210"}'
# → {"ok":true,"challengeId":"...","channel":"whatsapp","expiresIn":300,"attemptsAllowed":5}

# verify
curl -X POST http://localhost:3000/api/v1/otp/verify \
  -H "Authorization: Bearer kg_replace_this_with_your_api_key" -H "Content-Type: application/json" \
  -d '{"challengeId":"...","otp":"482913"}'
# → {"ok":true,"verified":true,"receipt":"kgr1....","receiptExpiresAt":"..."}
```

Replace `kg_replace_this_with_your_api_key` with the key shown once when you created the app.
The slug-scoped forms `/api/v1/apps/my-website/send-otp` and `/api/v1/apps/my-website/verify-otp`
work the same way and reject keys from other apps. Full spec: [`openapi.yaml`](openapi.yaml), or `/docs` in
the dashboard, where every snippet below has a copy button.

### JavaScript (browser)

```js
const res = await fetch('http://localhost:3000/api/v1/otp/send', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer kg_replace_this_with_your_api_key',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ phone: '+919876543210' }),
});
const { challengeId } = await res.json();
```

### Node.js 18+

```js
const res = await fetch(process.env.KODEGATE_URL + '/api/v1/otp/send', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${process.env.KODEGATE_KEY}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ phone: '+919876543210' }),
});
const data = await res.json();
```

### Python

```python
import os, requests

res = requests.post(
    "http://localhost:3000/api/v1/otp/send",
    headers={"Authorization": f"Bearer {os.environ['KODEGATE_KEY']}"},
    json={"phone": "+919876543210"},
    timeout=10,
)
data = res.json()
print(data["challengeId"])
```

Verify is the same shape: POST `/api/v1/otp/verify` with `{"challengeId": ..., "otp": "482913"}`.

## Feature checklist

Capabilities:

| Capability | KodeGate |
| --- | --- |
| Multi-app gateway with per-app slugs | yes |
| Several API keys per app, revoke, rotate | yes, with scopes |
| Per-app OTP length, expiry, attempts, template | yes |
| Code style (plain / spaced / grouped), bold, wording variants | yes, per app (`{{otp}}` follows the style, plus `{{otpSpaced}}`, `{a\|b}`) |
| One-click message presets (clean, minimal, security) | yes |
| Recipient cooldown, per-number caps, per-app quota | yes |
| IP allowlist with CIDR (IPv4 and IPv6) | yes, global and per app |
| Dashboard test console | yes |
| API docs in cURL, JavaScript, Node.js and Python | yes, with copy buttons |
| Mobile dashboard (drawer navigation, no sideways scroll) | yes |
| Activity log | yes, hash-chained audit |
| Health endpoint | yes (`/health`, `/api/health`) |
| WhatsApp Web linking | yes, on its own screen: QR or phone + 8-digit code |
| Multiple linked numbers with rotation, pause, repair, caps | yes, up to 5 |
| Per-app send-from: automatic, random or one pinned number | yes |
| Ban detection, cooldown, failover to the next number | yes |
| Official Meta Cloud API provider | yes |
| Local development mode | yes (`console` provider) |
| Deploy configs | Dockerfile, Compose, render.yaml |
| **New:** signed verification receipts | yes |
| **New:** signed webhooks on send and verify | yes |
| **New:** TOTP two-factor with recovery codes | yes |
| **New:** scrypt password hashing, server-side sessions, CSRF tokens | yes |
| **New:** per-app usage charts and quotas | yes |
| **New:** idempotency keys | yes |
| **New:** OpenAPI 3.1 spec | yes |
| **New:** zero-dependency core, dependency audit clean | yes |
| **New:** webhook URL guard (no localhost, private or link-local targets) | yes, with tests |
| **New:** signed sender alerts (banned / disconnected) | yes, one alert URL in Settings |
| **New:** light and dark theme (dark default, follows the system setting) | yes |
| **New:** `HEAD` answers like `GET` with no body | yes |
| **New:** one-command backup of `data/` | yes, `npm run backup` |
| **New:** CI on Node 20 and 22, Dependabot, issue templates | yes |

![On a phone](docs/screenshots/mobile-overview.png)

*The same dashboard on a phone: drawer navigation, full-width cards, no sideways scrolling.*

Deliberate differences: the dashboard is server-rendered (no React build), the API surface is
versioned and documented, and rotation is capped at five linked numbers per instance because
spreading sends across many numbers is the fastest way to lose all of them.

## Security

`SECURITY.md` has the rules, `docs/THREAT-MODEL.md` has the model. The short version: API keys and
session tokens are stored as hashes, OTPs are never stored in clear, every secret comparison is
constant time, the dashboard has CSRF tokens and a strict CSP, production refuses to boot without
`MASTER_KEY`, and the audit log is a hash chain.

## Tests

```bash
npm test        # 55 tests: crypto, validation, rate limits, audit chain, API and dashboard flows
npm run audit:verify
```

The suite covers the paths that matter: login, app creation, key creation and revocation, send,
wrong code, attempt exhaustion, expiry, single use, cooldown, daily cap, hourly quota, IP
blocking, receipts, idempotency, CSRF rejection, two-factor enrolment and login, sender choice
(auto, random, pinned), the link screen flow, static file traversal, webhook URL validation
(localhost, private ranges, metadata IP, IPv6 loopback), `HEAD` requests, the all-apps overview
chart and the phone-width table layout. GitHub Actions runs the same suite on Node 20 and 22 for
every push and pull request.

## Data, limits and backups

Everything lives in one JSON file, `data/db.json`, plus `data/` for WhatsApp sessions. It is read
once at boot and rewritten (atomically, via a temp file and `fsync`) on every change, with a
`db.json.bak` copy kept alongside. That is what makes the install one folder and one process, and
it also sets the ceiling:

- **One instance only.** Do not run two copies against the same `data/` folder, and do not put it
  on a network share. The file is the lock; two writers will overwrite each other.
- **Writes are serialised** through the single Node process. A few hundred OTP sends a minute is
  comfortable; sustained thousands is not, and the whole file is rewritten each time.
- **Memory holds the file.** Sizing is roughly the JSON on disk. Expired challenges, sessions,
  idempotency records and usage buckets older than 40 days are pruned every 10 minutes, so the file
  stays small under normal use; the audit log is the part that only grows.
- **Not a database.** There is no query language, no replication and no partial write. If you need
  those, put a real database behind the `webhook` provider or fork the `core/db.js` layer.

Back up by copying the folder, or let the script do it:

```bash
npm run backup                          # → backups/kodegate-YYYYMMDD-HHMMSS/
npm run backup -- --out /mnt/backups    # → /mnt/backups/kodegate-YYYYMMDD-HHMMSS/
```

Each run copies `data/` into a timestamped folder with a `manifest.json` (file list, sizes, time).
Plain files, no archive tool, so restoring is a copy back. DEPLOY.md has the restore steps.

## Project layout

```
src/
  app.js              HTTP server and dependency wiring
  config.js           environment parsing, fail-closed validation
  lib/                http router, crypto, validation, QR
  core/               db, audit, sessions, admin, apps, otp, usage, rate limits, webhooks
  providers/          console, webhook, cloud, baileys
  routes/             public API, dashboard pages, guards
  dashboard/          layout, pages, css, js
scripts/              admin:create, audit:verify
test/                 node:test suites
docs/THREAT-MODEL.md
```

## Repository topics

The GitHub page for this repo carries these topics (set on the repo page, under About → Topics):

```
whatsapp-otp  otp  whatsapp  otp-verification  two-factor-authentication  self-hosted
nodejs  baileys  whatsapp-api  api-gateway  sms-alternative  no-database
```

## Licence

MIT © 2026 Mohammad Huzaif.
