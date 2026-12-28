# Threat model

KodeGate sits between your product and a WhatsApp account. It holds two kinds of value: the
ability to send messages as your number, and the record of who verified which phone number.

## Assets

| Asset | Where it lives | Protection |
| --- | --- | --- |
| WhatsApp session keys | `data/baileys/<sender>/` (0600) | file permissions, host isolation |
| API keys | `data/db.json`, hashed with a master-key pepper | never recoverable, prefix only |
| OTP codes | never stored in clear; HMAC of code + challenge + phone hash | master key required to verify |
| Admin password | scrypt hash, per-hash salt | offline cracking is expensive |
| TOTP secret | AES-256-GCM with the master key | useless without `MASTER_KEY` |
| Webhook secret | AES-256-GCM | same |
| Audit trail | `data/audit.log`, hash-chained | tampering is detectable |

## Adversaries and what stops them

**A stranger on the internet.** Needs a key to reach the API. Without one: 401. With a stolen
key: scoped to one app, rate limited per key, per app and per IP, and revocable in one click.

**Someone guessing OTPs.** Each challenge allows `maxAttempts` (default 5) and is destroyed on
exhaustion. Verify attempts are limited per IP. Codes are bound to a challenge id, so a code
from one challenge cannot be replayed against another.

**Someone spamming your recipients.** Resend cooldown per number, daily cap per number, hourly
quota per app, idempotency keys so retries do not double-send.

**Someone who read your database.** API keys are peppered hashes, OTPs are gone after use,
session tokens are hashes, webhook secrets are encrypted. `MASTER_KEY` is the only thing that
turns the file into working credentials, which is why it lives in the environment.

**A malicious web page in the admin's browser.** Sessions are `HttpOnly` + `SameSite=Strict`,
forms carry a session-bound CSRF token, cross-site requests are rejected, and a strict CSP with
per-response nonces blocks injected script.

**A compromised dependency.** The core has zero runtime dependencies. Only the optional Baileys
provider and the QR renderer are third-party, both pinned to exact versions.

## Out of scope

- A compromised host (root can read `data/` and the environment).
- WhatsApp's own abuse detection, which can ban a linked number regardless of how politely you
  send.
- Denial of service at the network layer; put a reverse proxy with connection limits in front.
