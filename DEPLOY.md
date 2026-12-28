# Running KodeGate

Follow this top to bottom, in order. Every command is meant to be copied exactly as written.

## 0. What you need first

- A computer with **Node.js 20 or newer**. Check with `node -v`. If it prints `v20` or higher you are
  fine. If not, install it from https://nodejs.org (the LTS button).
- `git` installed. Check with `git --version`.
- One **spare** WhatsApp number on a phone you can pick up. Do not use your main number: the link
  this app makes is unofficial, and WhatsApp can ban a number that uses it.

If you would rather use Docker, do section 4 instead of sections 2 and 3, then continue from
section 5. Docker Desktop must be installed and running.

## 1. Get the code

```bash
git clone https://github.com/AnsariHacker07/kodegate.git
cd kodegate
```

The repo is public, so no username, password or token is needed. If git still asks, you have an old
credential helper for github.com; `git config --global credential.helper` shows which one.

## 2. Make your one secret key

KodeGate needs one long random value called `MASTER_KEY`. **You generate it yourself. It is not
downloaded, not emailed, and not provided anywhere.** Run this and copy the line it prints:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

You get something like `9f2c...` (64 characters). Keep it somewhere safe.

`MASTER_KEY` is what locks the stored data: it salts the stored codes and encrypts saved secrets.
**If you change or lose it later, previously encrypted data can no longer be read** and any saved
sessions stop working. Pick one value and keep using it.

## 3. Run it locally

```bash
npm install
cp .env.example .env
```

Now open `.env` in any text editor. Two lines must be filled in. Find them and edit:

```
MASTER_KEY=replace-this-with-your-64-character-key
WHATSAPP_PROVIDER=baileys
```

That first line is the key you generated in section 2. Save the file. Then create the dashboard
admin:

```bash
npm run admin:create
```

It asks for a username (press Enter to accept `admin`) and a password of at least 12 characters.
If you leave the password blank it prints a generated one once - copy it.

Start the app:

```bash
npm start
```

Leave that terminal open; the app runs until you stop it with Control+C.

## 4. Run it with Docker instead (optional)

Skip this section if you already did section 3.

In the `kodegate` folder, create a file called `.env` with these three lines:

```
MASTER_KEY=replace-this-with-your-64-character-key
ADMIN_PASSWORD=choose-a-password-of-12-or-more-characters
WHATSAPP_PROVIDER=baileys
```

Then:

```bash
docker compose up -d
```

That builds the image and starts it. `docker compose logs -f` shows what it is doing,
`docker compose down` stops it. Your data is kept in the `kodegate-data` volume between restarts.

## 5. First sign-in

Open http://localhost:3000 in a browser.

- If you used section 3: sign in with the username and password from `npm run admin:create`.
- If you used section 4: sign in as `admin` with the `ADMIN_PASSWORD` you set.

You land on the Overview page. If you see "No admin account yet", the admin step did not run - go
back and run `npm run admin:create`, then restart with `npm start`.

## 6. Turn on two-factor

Settings -> Two-factor authentication -> Set up 2FA.

It shows a secret. Add it to Google Authenticator (or any authenticator app) with "Enter a setup key",
then type the 6-digit code it generates into the box and press Enable 2FA. Save the recovery codes it
shows you - each one works once if you lose the phone.

## 7. Link the WhatsApp number

WhatsApp page -> **Link WhatsApp** (or **Link more WhatsApp** if a number is already linked). That
opens the link screen, which has both ways to connect:

- **QR:** on the phone open WhatsApp -> Settings -> Linked devices -> Link a device, and point the
  camera at the code. It refreshes every ~20 seconds; that is normal.
- **Phone number:** type the number (with or without the country code), press Get pairing code, then
  on that phone open WhatsApp -> Linked devices -> Link with phone number and type the 8-digit code.
  Use this when the phone you are linking is the one in your hand. The code expires in two minutes;
  press Get a new code if it runs out.

When the link succeeds the screen returns to the WhatsApp page and the number shows as **connected**.
The page lists every linked number with its own Pause, Repair and Unlink. "Repair" clears the saved
session and pairs the same slot again; use it when a number shows "logged_out" or stops sending.

## 8. Create an app and get a key

Apps & keys -> New app. Give it a name, for example `My website`. Press Create app.

The page then shows the API key **once**, in a green box. Copy it immediately - it is stored hashed
and can never be shown again. If you lose it, create another key on the same page and revoke the old
one.

## 9. Send yourself a test code

On the app page, use the Test console: type your phone number with country code (for example
`+919876543210`), press Send code. The code arrives on WhatsApp. Type it into the box and press
Verify code. You should see `"verified": true` and a receipt.

If the code does not arrive, check that the WhatsApp page shows the number as connected.

## 10. Call it from your site

Open API docs in the sidebar. It shows send, verify, receipt-check and usage with your server address
already filled in, in cURL, JavaScript, Node.js and Python, each with a copy button. The short
version:

```bash
curl -X POST http://localhost:3000/api/v1/otp/send \
  -H "Authorization: Bearer kg_replace_this_with_your_api_key" \
  -H "Content-Type: application/json" \
  -d '{"phone":"+919876543210"}'
```

The reply contains a `challengeId`. Send that plus the code the user typed:

```bash
curl -X POST http://localhost:3000/api/v1/otp/verify \
  -H "Authorization: Bearer kg_replace_this_with_your_api_key" \
  -H "Content-Type: application/json" \
  -d '{"challengeId":"replace-this-with-the-challengeId-from-the-first-call","otp":"123456"}'
```

A successful verify returns `"verified": true` and a `receipt`.

## 11. Settings you may want to change

| In `.env` | What it does | Default |
| --- | --- | --- |
| `MASTER_KEY` | Required. Locks the stored data. | none |
| `WHATSAPP_PROVIDER` | Starting provider: `baileys` (linked phone), `cloud` (Meta official API), `webhook` (your own bridge), `console` (testing only). You can switch it later on the WhatsApp page, and that choice is saved. | `console` |
| `PORT` | Port the app listens on | `3000` |
| `PUBLIC_BASE_URL` | The address people reach it on; used in the docs page | empty |
| `BLOCKED_PAIRING_NUMBERS` | Numbers that may never be linked as a sender, digits only, comma separated (keeps a personal line out of the pool) | empty |
| `TRUST_PROXY` | Leave at `0` unless a proxy sits in front | `0` |
| `COOKIE_SECURE` | Keep on when the site is served over HTTPS | on in production |
| `ADMIN_USER` / `ADMIN_PASSWORD` | First-run admin only. Remove the password after the first start. | `admin` / empty |

Inside the dashboard, Settings has the per-gateway limits: IP allowlist, message wording variants,
resend cooldown, send pacing, and the per-number hourly and daily caps. Each app has its own code
length, expiry, attempt limit, quota, message template and **Send from** choice (automatic, random,
or one specific linked number).

## 12. Keeping it running

- Put HTTPS in front of it (nginx, Caddy or a host that does it for you) and set `PUBLIC_BASE_URL`.
- Back up the `data/` folder, or the `kodegate-data` volume. It holds the WhatsApp link and the
  database. Without it you have to link the phone again.
- To update: `git pull`, then `npm install` and restart (`npm start`), or
  `docker compose up -d --build` for Docker.
- `npm test` runs the test suite. `npm run audit:verify` checks the activity log has not been edited.

### Backup and restore

`data/` holds everything: `db.json` (apps, keys, admin, challenges, usage), the audit log and the
WhatsApp sessions. Copy it and you can rebuild the instance without linking the phone again.

Back up, from the `kodegate` folder:

```bash
npm run backup                            # writes backups/kodegate-YYYYMMDD-HHMMSS/
npm run backup -- --out /mnt/backups      # or straight onto another disk
```

Each folder holds a full copy of `data/` plus `manifest.json` (file list, sizes, timestamp). Nothing
is archived, so you can read or copy any file straight out of it.

With Docker the data sits in the `kodegate-data` volume, so copy it out of the container:

```bash
docker compose cp kodegate:/app/data ./data-backup-$(date +%Y%m%d)
```

Restore, on the same machine or a new one:

1. Stop KodeGate: `Ctrl+C` for `npm start`, or `docker compose down`.
2. Move the current data aside, then put the backup in place:
   ```bash
   mv data data-broken-$(date +%Y%m%d)
   cp -a backups/kodegate-20261227-101500 data
   ```
3. Start it again with **the same `MASTER_KEY`** the backup was made with (`npm start`, or
   `docker compose up -d`). Sessions, TOTP secrets and encrypted values are sealed with that key;
   a different one means signing in again and re-linking the phone.
4. Check it came back: `npm run audit:verify` should still pass, and the WhatsApp page should list
   your number as online without a QR.

For Docker, put the folder back into the volume instead of step 2:

```bash
docker compose up -d          # so the container exists
docker compose cp ./data-backup-20261227 kodegate:/app/data
docker compose restart
```

Keep backups somewhere other than the machine you run KodeGate on. A copy on the same disk does not
survive a dead disk.

## 13. When something goes wrong

| What you see | What it means |
| --- | --- |
| "Configuration problems" and the app stops | A required value is missing. The message names it. |
| "No admin account yet" on the login page | Run `npm run admin:create`, then restart. |
| "No linked WhatsApp number is available" | No number is linked, or every number is paused, cooling down or over its cap. Check the WhatsApp page. |
| No QR appears on the link screen | WhatsApp sends a code a few seconds after the screen opens. If it stays empty, press Repair on that number and open the link screen again. |
| Codes never arrive | The number is not linked, or the app is set to `WHATSAPP_PROVIDER=console`, which only prints to the terminal. |
| "That code is not correct" | Wrong digits, or the code expired (5 minutes by default). Send a new one. |
| "This number reached its daily OTP limit" | The safety cap. Raise the app's daily cap if it is too strict. |
| Login says "Too many attempts" | Wait a few minutes; the lockout clears itself. |
