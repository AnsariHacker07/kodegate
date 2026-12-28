# Changelog

All notable changes to KodeGate are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-27

First release. One process, a JSON file, no external database.

### Added

- **Apps and keys.** Several apps per instance, each with its own slug, message template, OTP rules,
  quota, IP allowlist and webhook. Several API keys per app with scopes (`otp:send`, `otp:verify`,
  `usage:read`), rotation and revocation, prefixes and last-used tracking.
- **OTP flow.** Send and verify endpoints, slug-scoped forms, configurable length, expiry, attempt
  cap, single use, resend cooldown, per-phone daily cap, per-app hourly quota and idempotency keys.
- **Signed verification receipts** that a backend can check later instead of trusting a bare `ok`.
- **Signed webhooks** for `otp.sent` and `otp.verified`, three delivery attempts, HMAC signature.
- **WhatsApp numbers.** Up to five linked numbers, each with its own session, QR or phone + 8-digit
  pairing code on a dedicated link screen, per-number pause, repair, rename, unlink, counters,
  hourly and daily caps, least-recently-used rotation with failover, cooldown and ban handling.
- **Per-app send-from**: automatic, random, or one specific number, with the sender recorded on every
  send.
- **Providers**: WhatsApp Web via Baileys (unofficial, ban risk), Meta Cloud API, a webhook bridge,
  and a console provider for local development. Switchable from the dashboard.
- **Dashboard**: overview with a 14-day chart, apps and keys, test console, activity log, settings,
  API docs in cURL, JavaScript, Node.js and Python, dark theme by default with a light option, and a
  layout that works on a phone.
- **Security**: scrypt password hashing, server-side sessions, CSRF tokens, strict CSP, TOTP
  two-factor with recovery codes, constant-time secret comparisons, hash-chained audit log.
- **Sender alerts.** A signed `sender.banned` / `sender.disconnected` webhook to one alert URL set
  in Settings, so an outage does not sit unnoticed.
- **Webhook URL guard.** App and alert webhook URLs must resolve to a public address; localhost,
  `.local` and `.internal` names, private ranges, loopback, link-local (including the cloud metadata
  IP) and IPv4-mapped IPv6 are refused at save time. Plain `http://` is allowed but flagged on the
  app page.
- **Dashboard theme.** Dark by default, a toggle in the top bar, remembered per browser, and a light
  theme that also applies when the system asks for it.
- **`HEAD` requests** answer exactly like `GET`, headers and all, with no body.
- **All-apps overview chart** with a caption saying it is the total, activity entries with a date and
  time, and tables that become cards at phone width instead of scrolling sideways.
- **Accessibility.** Visible `:focus-visible` rings and `prefers-reduced-motion` support.
- **Operations**: `/health` endpoint, Dockerfile, Compose file, `render.yaml`, `npm run backup` with
  restore steps in DEPLOY.md, `npm run audit:verify`, CI on Node 20 and 22, Dependabot for npm and
  Actions, issue templates and CONTRIBUTING.md.

### Known limits

- One instance only. The JSON database is not shared between processes.
- Designed for small and medium traffic: tens of thousands of OTPs a day, not millions.
- Baileys is unofficial and can get a number banned. Use a spare number.
