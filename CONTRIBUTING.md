# Contributing to KodeGate

Small project, small rules: keep the core dependency-free, keep the tests green, keep the diff
readable.

## Setup

```bash
git clone https://github.com/AnsariHacker07/kodegate.git
cd kodegate
npm ci
cp .env.example .env
node -e "console.log('MASTER_KEY=' + require('crypto').randomBytes(32).toString('hex'))" >> .env
npm run admin:create
npm start            # http://localhost:3000
```

Node 20.11 or newer. There is no build step: the dashboard is server-rendered and the assets are
plain CSS and JavaScript.

## Tests

```bash
npm test             # node --test test/*.test.js
```

Every change needs a test that would fail without it. The suite is fast (about two seconds), so run
it before every commit, not just before a pull request. If you touch the router, the webhook URL
checks, the OTP path or the dashboard pages, add a case to `test/http.test.js` or
`test/unit.test.js` rather than testing by hand.

`npm run audit:verify` checks the activity log's hash chain.

## What belongs here

- A bug fix with a regression test.
- A capability that fits one process and a JSON file. Anything that needs Redis, Postgres or a
  worker fleet is out of scope.
- Documentation fixes. If the README says something the code does not do, that is a bug.

## Pull requests

1. One change per pull request. Two unrelated fixes are two pull requests.
2. Say what breaks without it, and how you tested it. Screenshots for dashboard changes, at desktop
   and phone width.
3. Do not reformat files you are not changing; it makes the diff unreadable.
4. Do not commit secrets, `.env` files, the `data/` folder or phone numbers.
5. Keep the public API stable. If a response shape has to change, say so in the pull request and add
   a `CHANGELOG.md` entry.

## Commit style

Short imperative subject, then why in the body:

```
Add HEAD support to the router

Monitoring tools probe with HEAD and were getting 404. Treat HEAD as GET
and drop the body, keeping status and headers.
```

Prefixes are fine but not required: `fix:`, `feat:`, `docs:`, `test:`, `chore:`. No merge commits
from `main`; rebase instead.

## Security

Report vulnerabilities privately through the repository's Security tab, not in a public issue. See
`SECURITY.md`.
