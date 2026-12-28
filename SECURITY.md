# Security

## Reporting a problem

Open a private security advisory on this repository, or email the maintainer listed on the
GitHub profile. Please do not open a public issue for anything exploitable.

## Design rules this project holds itself to

- **Nothing is trusted from the client.** Phone numbers are normalized and length-checked;
  every string that reaches storage is validated; unknown fields are ignored.
- **Secrets are stored hashed or encrypted.** API keys: HMAC-SHA256 with a master-key pepper,
  looked up by key id. OTP codes: HMAC with the challenge id and a phone hash, never stored in
  clear. Webhook and SMS secrets: AES-256-GCM. Admin password: scrypt with a per-hash salt.
- **Every comparison of a secret is constant time** (`crypto.timingSafeEqual`).
- **One code, one use.** A challenge is deleted the moment it verifies, on expiry, or when the
  attempt cap is hit. Receipts are HMAC-signed and expire after 24 hours.
- **Rate limits stack.** Per IP, per API key, per app hour, per phone day, plus a resend
  cooldown and an exponential lockout on repeated failures.
- **The dashboard is a session cookie away from nothing.** Sessions are opaque, stored hashed,
  expire on idle and absolutely, rotate on login and are revoked on logout. Two-factor (TOTP)
  and single-use recovery codes are built in.
- **CSRF is checked twice:** a session-bound token in every form or `X-CSRF-Token` header, plus
  an origin / `Sec-Fetch-Site` check.
- **Fail closed.** Production refuses to boot without `MASTER_KEY`, without a non-console
  provider, or with an insecure cookie flag.
- **Audit trail with a hash chain.** `data/audit.log` is append-only and each line hashes the
  previous one, so `npm run audit:verify` catches edits or deletions.

## Known risks you accept by running this

- **Baileys is unofficial.** Linking a number to WhatsApp Web through an unofficial client
  breaks WhatsApp's Terms of Service and can get that number banned, permanently. Use a spare
  number. Prefer the official Meta Cloud API provider for production traffic.
- **Hosting matters.** This process holds WhatsApp session keys in `data/`. Anyone who can read
  that directory can act as the linked number. Run it on a host you control, keep `data/`
  backed up and private, and put TLS in front of it.
- **In-memory rate limits reset on restart.** Persistent caps (per phone per day, per app hour)
  live in the database; the per-IP sliding windows do not.
