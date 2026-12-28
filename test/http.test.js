import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCore, startServer, cookieJar, extractCsrf, formBody } from './helpers.js';

async function post(base, path, body, { jar, headers = {}, json = false } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      ...(json ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/x-www-form-urlencoded' }),
      ...(jar ? { Cookie: jar.header() } : {}),
      Origin: base,
      ...headers,
    },
    body: json ? JSON.stringify(body) : formBody(body),
    redirect: 'manual',
  });
  if (jar) jar.store(res);
  return res;
}

async function get(base, path, { jar, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, { headers: { ...(jar ? { Cookie: jar.header() } : {}), ...headers }, redirect: 'manual' });
  if (jar) jar.store(res);
  return res;
}

test('dashboard and API end to end', async (t) => {
  const { core } = await makeCore();
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();

  await t.test('health endpoint answers', async () => {
    const res = await fetch(`${base}/health`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.service, 'kodegate');
  });

  await t.test('login page renders and wrong password is rejected', async () => {
    const page = await get(base, '/login');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Sign in/);
    const bad = await post(base, '/login', { user: 'admin', password: 'nope' }, { jar });
    assert.equal(bad.status, 401);
  });

  await t.test('correct password signs in and the dashboard renders', async () => {
    const res = await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
    assert.equal(res.status, 303);
    assert.ok(jar.get('kg_session'), 'session cookie set');
    const home = await get(base, '/', { jar });
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /Overview/);
    assert.match(html, /Content-Security-Policy|KodeGate/);
  });

  await t.test('every dashboard page renders', async () => {
    for (const path of ['/apps', '/whatsapp', '/audit', '/settings', '/docs']) {
      const res = await get(base, path, { jar });
      assert.equal(res.status, 200, `${path} should render`);
    }
  });

  await t.test('state-changing form without a CSRF token is refused', async () => {
    const res = await post(base, '/apps', { name: 'Nope', slug: 'nope' }, { jar });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location') || '', /err=/);
    assert.equal(core.apps.list().length, 0);
  });

  let appId = '';
  let apiKey = '';

  await t.test('creating an app shows the key once', async () => {
    const page = await get(base, '/apps', { jar });
    const csrf = extractCsrf(await page.text());
    assert.ok(csrf);
    const res = await post(base, '/apps', { _csrf: csrf, name: 'My site', slug: 'my-site' }, { jar });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Copy this key now/);
    const match = /kg_[A-Za-z0-9]{6,16}_[A-Za-z0-9_-]{20,}/.exec(html);
    assert.ok(match, 'api key present in the response');
    apiKey = match[0];
    const app = core.apps.getBySlug('my-site');
    appId = app.id;
  });

  await t.test('API rejects missing and malformed keys', async () => {
    const noKey = await post(base, '/api/v1/otp/send', { phone: '+919876543210' }, { json: true });
    assert.equal(noKey.status, 401);
    const badKey = await post(base, '/api/v1/otp/send', { phone: '+919876543210' }, { json: true, headers: { Authorization: 'Bearer kg_abcdef1234_zzzzzzzzzzzzzzzzzzzzzzzz' } });
    assert.equal(badKey.status, 401);
  });

  let challengeId = '';
  let devCode = '';

  await t.test('send OTP succeeds with a valid key', async () => {
    const res = await post(base, '/api/v1/otp/send', { phone: '+919876543210' }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.ok(body.challengeId);
    assert.ok(body.devCode, 'console provider returns the code in development');
    assert.equal(body.message.includes('3210'), true);
    challengeId = body.challengeId;
    devCode = body.devCode;
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy'));
  });

  await t.test('a wrong code fails with attempts left', async () => {
    const wrong = devCode === '000000' ? '111111' : '000000';
    const res = await post(base, '/api/v1/otp/verify', { challengeId, otp: wrong }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.equal(body.code, 'invalid_code');
    assert.equal(body.attemptsLeft, 4);
  });

  let receipt = '';

  await t.test('the right code verifies and returns a signed receipt', async () => {
    const res = await post(base, '/api/v1/otp/verify', { challengeId, otp: devCode }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.verified, true);
    assert.ok(body.receipt.startsWith('kgr1.'));
    receipt = body.receipt;
  });

  await t.test('the same code cannot be used twice', async () => {
    const res = await post(base, '/api/v1/otp/verify', { challengeId, otp: devCode }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.code, 'challenge_not_found');
  });

  await t.test('the receipt verifies, and a tampered one does not', async () => {
    const good = await post(base, '/api/v1/otp/receipts/verify', { receipt }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(good.status, 200);
    const goodBody = await good.json();
    assert.equal(goodBody.valid, true);
    assert.equal(goodBody.claims.app, 'my-site');
    const tampered = `${receipt.slice(0, -3)}abc`;
    const bad = await post(base, '/api/v1/otp/receipts/verify', { receipt: tampered }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(bad.status, 400);
  });

  await t.test('resend cooldown blocks a second send to the same number', async () => {
    const res = await post(base, '/api/v1/otp/send', { phone: '+919876543210' }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    const body = await res.json();
    assert.equal(res.status, 429);
    assert.equal(body.code, 'cooldown');
    assert.ok(res.headers.get('retry-after'));
  });

  await t.test('slug-scoped endpoint rejects a key from another app', async () => {
    const res = await post(base, '/api/v1/apps/other-app/send-otp', { phone: '+919876543299' }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'wrong_app');
  });

  await t.test('usage endpoint needs the usage:read scope', async () => {
    const denied = await fetch(`${base}/api/v1/usage`, { headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(denied.status, 403);
    const app = core.apps.getBySlug('my-site');
    const { token } = core.apps.createKey(app.id, { name: 'reader', scopes: ['usage:read'] });
    const allowed = await fetch(`${base}/api/v1/usage`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.equal(body.ok, true);
    assert.ok(body.series.length >= 14);
  });

  await t.test('per-app IP allowlist blocks other addresses', async () => {
    const app = core.apps.getBySlug('my-site');
    core.apps.update(app.id, { ipAllowlist: ['10.9.9.9'] });
    const res = await post(base, '/api/v1/otp/send', { phone: '+919876543298' }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'ip_blocked');
    core.apps.update(app.id, { ipAllowlist: [] });
  });

  await t.test('idempotency key replays the first response', async () => {
    const headers = { Authorization: `Bearer ${apiKey}`, 'Idempotency-Key': 'order-1234' };
    const first = await post(base, '/api/v1/otp/send', { phone: '+919876543277' }, { json: true, headers });
    const firstBody = await first.json();
    assert.equal(first.status, 200, JSON.stringify(firstBody));
    const second = await post(base, '/api/v1/otp/send', { phone: '+919876543277' }, { json: true, headers });
    const secondBody = await second.json();
    assert.equal(secondBody.challengeId, firstBody.challengeId);
    assert.equal(secondBody.replayed, true);
  });

  await t.test('malformed JSON and oversized bodies are rejected', async () => {
    const badJson = await fetch(`${base}/api/v1/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: '{"phone":',
    });
    assert.equal(badJson.status, 400);
    const big = await fetch(`${base}/api/v1/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ phone: '1'.repeat(80_000) }),
    });
    assert.equal(big.status, 413);
  });

  await t.test('static assets serve and traversal is refused', async () => {
    const css = await fetch(`${base}/assets/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const traversal = await fetch(`${base}/assets/..%2f..%2fpackage.json`);
    assert.notEqual(traversal.status, 200);
    const dotdot = await fetch(`${base}/assets/%2e%2e/%2e%2e/package.json`);
    assert.notEqual(dotdot.status, 200);
  });

  await t.test('audit page shows the actions and the chain is intact', async () => {
    const res = await get(base, '/audit', { jar });
    const html = await res.text();
    assert.match(html, /otp\.sent/);
    assert.match(html, /key\.created/);
    assert.equal(core.audit.verify().ok, true);
  });

  await t.test('revoking a key stops it immediately', async () => {
    const app = core.apps.getBySlug('my-site');
    const page = await get(base, `/apps/${app.id}`, { jar });
    const csrf = extractCsrf(await page.text());
    const key = core.apps.listKeys(app.id).find((k) => k.name === 'Default key');
    const res = await post(base, `/apps/${app.id}/keys/${key.id}/revoke`, { _csrf: csrf }, { jar });
    assert.equal(res.status, 303);
    const after = await post(base, '/api/v1/otp/send', { phone: '+919876543288' }, { json: true, headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(after.status, 401);
  });

  await t.test('logout revokes the session', async () => {
    const page = await get(base, '/', { jar });
    const csrf = extractCsrf(await page.text());
    const out = await post(base, '/logout', { _csrf: csrf }, { jar });
    assert.equal(out.status, 303);
    jar.clear();
    const home = await get(base, '/', { jar });
    assert.equal(home.status, 303);
    assert.match(home.headers.get('location'), /\/login/);
  });
});

test('two-factor enrolment and login', async (t) => {
  const { core } = await makeCore();
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();
  const { totpCode, base32Decode } = await import('../src/lib/crypto.js');

  await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
  const settingsPage = await get(base, '/settings', { jar });
  const csrf = extractCsrf(await settingsPage.text());
  const begin = await post(base, '/settings/totp/begin', { _csrf: csrf }, { jar });
  const html = await begin.text();
  const secret = /class="token">([A-Z2-7]{16,})</.exec(html)?.[1];
  assert.ok(secret, 'enrolment secret rendered');

  const step = Math.floor(Date.now() / 1000 / 30);
  const code = totpCode(base32Decode(secret), step);
  const confirm = await post(base, '/settings/totp/confirm', { _csrf: csrf, code }, { jar });
  const confirmHtml = await confirm.text();
  assert.match(confirmHtml, /Save these recovery codes now/);
  assert.equal(core.admin.totpEnabled(), true);

  // fresh login now needs the second factor
  jar.clear();
  const login = await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get('location'), '/login/totp');
  const blocked = await get(base, '/', { jar });
  assert.equal(blocked.status, 303);

  const totpPage = await get(base, '/login/totp', { jar });
  const totpCsrf = extractCsrf(await totpPage.text());
  const wrong = await post(base, '/login/totp', { _csrf: totpCsrf, code: '000000' }, { jar });
  assert.equal(wrong.status, 401);
  // Replay protection records the step used at enrolment, so the login uses the next one.
  const nextStep = step + 1;
  const goodCode = totpCode(base32Decode(secret), nextStep);
  const ok = await post(base, '/login/totp', { _csrf: totpCsrf, code: goodCode }, { jar });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/');
  const home = await get(base, '/', { jar });
  assert.equal(home.status, 200);
});

test('linking has its own screen and pairs by code', async (t) => {
  const calls = [];
  const senders = [{ id: 'snd_1', label: 'OTP line', phone: null, status: 'connecting', paused: false, hasQr: true, counters: {} }];
  const provider = {
    name: 'baileys',
    channel: 'whatsapp',
    async ready() { return false; },
    status() { return { name: 'baileys', ready: false, detail: '0/1 linked number(s) online', senders }; },
    async requestPairingCode(id, phone) { calls.push({ id, phone }); return { code: 'ABCD-1234' }; },
    async createSender({ label }) { const s = { id: 'snd_2', label, status: 'connecting', phone: null, hasQr: true, counters: {} }; senders.push(s); return s; },
    async send() { throw Object.assign(new Error('no number'), { status: 503 }); },
  };
  const { core } = await makeCore({ provider, blockedPairingNumbers: '919000000001' });
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();
  await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });

  // Pool page: no linking UI, just the pool and the button that opens the link screen.
  const pool = await (await get(base, '/whatsapp', { jar })).text();
  assert.match(pool, /Link more WhatsApp/, 'a number is already linked, so the button says link more');
  assert.doesNotMatch(pool, /Get pairing code/, 'the link form is not on the pool page');
  assert.doesNotMatch(pool, /Scan a QR code/, 'the QR is not on the pool page');

  // Link screen: QR and the phone form, no pool.
  const linkPage = await get(base, '/whatsapp/link', { jar });
  assert.equal(linkPage.status, 200);
  const link = await linkPage.text();
  assert.match(link, /Scan a QR code/);
  assert.match(link, /Or link with a phone number/);
  assert.match(link, /Get pairing code/);
  assert.doesNotMatch(link, /data-sender=/, 'the pool is not shown on the link screen');

  const csrf = extractCsrf(link);
  const blocked = await post(base, '/whatsapp/snd_1/pair', { _csrf: csrf, phone: '90000 00001' }, { jar });
  assert.equal(blocked.status, 303);
  assert.equal(calls.length, 0, 'the reserved number never reaches the provider');

  const paired = await post(base, '/whatsapp/snd_1/pair', { _csrf: csrf, phone: '98765 43210' }, { jar });
  assert.equal(paired.status, 303);
  assert.ok(paired.headers.get('location').startsWith('/whatsapp/link'), 'the code comes back on the link screen');
  assert.deepEqual(calls[0], { id: 'snd_1', phone: '919876543210' });
  const after = await (await get(base, '/whatsapp/link', { jar })).text();
  assert.match(after, /ABCD-1234/);
  assert.match(after, /data-countdown/);
  assert.match(after, /\+91 98765 43210/, 'the card shows the normalised number');
});

test('an empty pool says Link WhatsApp and the link screen still shows a QR when one number is already linked', async (t) => {
  const senders = [];
  const provider = {
    name: 'baileys',
    channel: 'whatsapp',
    async ready() { return senders.some((s) => s.status === 'connected'); },
    status() { return { name: 'baileys', ready: false, detail: 'pool', senders }; },
    async createSender({ label }) { const s = { id: `snd_${senders.length + 1}`, label, status: 'connecting', phone: null, hasQr: true, counters: {} }; senders.push(s); return s; },
    async requestPairingCode() { return { code: 'WXYZ-9876' }; },
    async send() { return { id: 'x', channel: 'whatsapp' }; },
  };
  const { core } = await makeCore({ provider });
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();
  await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });

  const empty = await (await get(base, '/whatsapp', { jar })).text();
  assert.match(empty, />Link WhatsApp</, 'no number yet: the button is Link WhatsApp');

  // Opening the link screen with nothing linked creates one and shows the QR.
  const first = await (await get(base, '/whatsapp/link', { jar })).text();
  assert.match(first, /Scan a QR code/);
  assert.equal(senders.length, 1);

  // Now one number is linked; opening the link screen again must still show a QR, not the linked state.
  senders[0].status = 'connected';
  senders[0].phone = '919876543210';
  const more = await (await get(base, '/whatsapp/link', { jar })).text();
  assert.match(more, /Scan a QR code/, 'link-more still gets a fresh QR');
  assert.equal(senders.length, 2, 'a second sender is created for the new number');
  assert.doesNotMatch(more, /data-sender=/, 'linked numbers are not listed on the link screen');

  const pool = await (await get(base, '/whatsapp', { jar })).text();
  assert.match(pool, /Link more WhatsApp/);
});
test('provider can be switched from the dashboard and survives a restart', async (t) => {
  const dataDir = (await import('./helpers.js')).tempDir();
  const first = await makeCore({ dataDir, provider: { name: 'console', channel: 'console', async ready() { return true; }, status() { return { name: 'console', ready: true, detail: 'test sink' }; }, async send() { return { id: 'x', channel: 'console' }; } } });
  const server = await startServer(first.core);
  const jar = cookieJar();
  await post(server.base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
  const csrf = extractCsrf(await (await get(server.base, '/whatsapp', { jar })).text());
  const res = await post(server.base, '/whatsapp/provider', { _csrf: csrf, provider: 'webhook' }, { jar });
  assert.equal(res.status, 303);
  await server.close();
  assert.equal(first.core.settings.get().provider, 'webhook', 'choice is saved');

  const { buildCore } = await import('../src/app.js');
  const { config } = await import('../src/config.js');
  const restarted = await buildCore({
    config: { ...config, dataDir, isProduction: false, cookieSecure: false },
    masterKey: (await import('./helpers.js')).MASTER_KEY,
    log: { info() {}, warn() {}, error() {}, log() {} },
  });
  assert.equal(restarted.provider.status().name, 'webhook', 'saved provider is used after a restart');
});

test('the link screen leaves for the pool once and the pool never reloads itself', async () => {
  const { readFile } = await import('node:fs/promises');
  const asset = await readFile(new URL('../src/dashboard/assets/app.js', import.meta.url), 'utf8');
  assert.equal(asset.includes('__KG_RELOADED__'), false, 'a window flag is wiped by the reload and loops forever');
  assert.match(asset, /location\.replace\('\/whatsapp'\)/, 'the link screen goes back to the pool when done');
  assert.match(asset, /kgLinkDone/, 'that redirect is guarded once per sender');
  assert.match(asset, /clearInterval\(timer\)/, 'polling stops once the number is connected');
  const decl = asset.indexOf('let timer = null;');
  const firstTick = asset.indexOf('tick();');
  assert.ok(decl > 0 && decl < firstTick, 'timer is declared before the first poll');
  assert.equal(/location\.reload\(\)/.test(asset), false, 'nothing reloads the page any more');
});

test('api docs show cURL, JavaScript, Node.js and Python for every endpoint', async () => {
  const { docsPage } = await import('../src/dashboard/pages.js');
  const html = docsPage({ session: {}, csrf: 'x', nonce: 'n', baseUrl: 'http://localhost:3000', apps: [{ slug: 'my-website' }] });
  for (const lang of ['curl', 'js', 'node', 'python']) {
    assert.ok(html.includes(`data-lang-tab="${lang}"`), `tab for ${lang}`);
    assert.ok(html.includes(`data-lang="${lang}"`), `block for ${lang}`);
  }
  assert.equal((html.match(/data-lang="python"/g) || []).length, 4, 'python for send, verify, receipt, usage');
  assert.equal((html.match(/data-copy=/g) || []).length >= 16, true, 'a copy button per snippet');
  assert.ok(html.includes('requests.post'), 'real python example');
  assert.ok(html.includes('process.env.KODEGATE_KEY'), 'real node example');
  assert.ok(html.includes('/api/v1/otp/send'), 'real endpoint');
});

test('an app sends from its chosen number and the send is recorded', async (t) => {
  const sent = [];
  const provider = {
    name: 'console', channel: 'console',
    async ready() { return true; },
    status() { return { name: 'console', ready: true, detail: 'test sink' }; },
    async send(payload) { sent.push(payload); return { id: 'x', channel: 'console', senderId: 'wa_pick', senderLabel: 'OTP line' }; },
  };
  const { core } = await makeCore({ provider });
  const { base, close } = await startServer(core);
  t.after(close);
  const app = core.apps.create({ name: 'Pinned app' });
  core.apps.update(app.id, { sendFrom: 'wa_pick' });
  const { token } = core.apps.createKey(app.id, { name: 'k', scopes: ['otp:send'] });

  const res = await post(base, '/api/v1/otp/send', { phone: '+919876543210' }, { json: true, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].senderId, 'wa_pick', 'the pinned number is passed to the provider');
  assert.equal(sent[0].mode, 'auto');
  const challenge = core.db.data.challenges.find((c) => c.senderLabel === 'OTP line');
  assert.ok(challenge, 'the challenge remembers which number sent it');

  core.apps.update(app.id, { sendFrom: 'random' });
  await post(base, '/api/v1/otp/send', { phone: '+919876543211' }, { json: true, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(sent[1].senderId, null);
  assert.equal(sent[1].mode, 'random');
});

test('a pinned number that is unavailable fails with a clear 503', async (t) => {
  const provider = {
    name: 'baileys', channel: 'whatsapp',
    async ready() { return true; },
    status() { return { name: 'baileys', ready: true, detail: '1/1', senders: [] }; },
    async send() { throw Object.assign(new Error('This app sends from OTP line, but it is paused.'), { status: 503, code: 'sender_unavailable' }); },
  };
  const { core } = await makeCore({ provider });
  const { base, close } = await startServer(core);
  t.after(close);
  const app = core.apps.create({ name: 'Pinned app 2' });
  core.apps.update(app.id, { sendFrom: 'wa_x' });
  const { token } = core.apps.createKey(app.id, { name: 'k', scopes: ['otp:send'] });
  const res = await post(base, '/api/v1/otp/send', { phone: '+919876543212' }, { json: true, headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(body.code, 'sender_unavailable');
  assert.match(body.error, /paused/);
});

test('HEAD answers like GET without a body', async (t) => {
  const { core } = await makeCore();
  const { base, close } = await startServer(core);
  t.after(close);
  const getRes = await fetch(`${base}/login`);
  const headRes = await fetch(`${base}/login`, { method: 'HEAD' });
  assert.equal(getRes.status, 200);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), getRes.headers.get('content-type'));
  assert.equal(headRes.headers.get('content-length'), getRes.headers.get('content-length'));
  assert.equal(await headRes.text(), '', 'no body on HEAD');
  const apiHead = await fetch(`${base}/api/health`, { method: 'HEAD' });
  assert.equal(apiHead.status, 200);
  assert.equal(await apiHead.text(), '');
  const missing = await fetch(`${base}/nope`, { method: 'HEAD' });
  assert.equal(missing.status, 404);
});

test('a private webhook URL is refused and a plain http one is flagged', async (t) => {
  const { core } = await makeCore();
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();
  await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
  const appsHtml = await (await get(base, '/apps', { jar })).text();
  const csrf = extractCsrf(appsHtml);
  const created = await post(base, '/apps', { _csrf: csrf, name: 'Hook app', slug: 'hook-app' }, { jar });
  assert.ok([200, 303].includes(created.status), `app created (${created.status})`);
  const app = core.apps.list().find((a) => a.slug === 'hook-app');
  assert.ok(app, 'the app exists');

  const page = await (await get(base, `/apps/${app.id}`, { jar })).text();
  const pageCsrf = extractCsrf(page);
  const blocked = await post(
    base,
    `/apps/${app.id}/integrations`,
    { _csrf: pageCsrf, webhookEnabled: '1', webhookUrl: 'http://169.254.169.254/latest', webhookSecret: 's3cret' },
    { jar }
  );
  assert.equal(blocked.status, 303);
  const blockedWhere = blocked.headers.get('location') || '';
  assert.match(decodeURIComponent(blockedWhere.replace(/\+/g, ' ')), /public address/, 'the redirect carries the reason');
  const afterBlocked = await (await get(base, blockedWhere, { jar })).text();
  assert.match(afterBlocked, /public address/, 'the page says why it was refused');
  assert.equal(core.apps.get(app.id).config.webhook.url, '', 'nothing was stored');

  const allowed = await post(
    base,
    `/apps/${app.id}/integrations`,
    { _csrf: pageCsrf, webhookEnabled: '1', webhookUrl: 'http://example.com/hook', webhookSecret: 's3cret' },
    { jar }
  );
  assert.equal(allowed.status, 303);
  assert.equal(core.apps.get(app.id).config.webhook.url, 'http://example.com/hook');
  const afterHttp = await (await get(base, `/apps/${app.id}`, { jar })).text();
  assert.match(afterHttp, /Plain http:\/\/ webhook/, 'plain http is allowed but called out');
  assert.equal(core.apps.get(app.id).config.webhook.insecure, true, 'the app knows the webhook is unencrypted');
});

test('overview chart covers every app and the apps table stacks on a phone', async (t) => {
  const { core } = await makeCore();
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();
  await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
  const first = core.apps.create({ name: 'One' });
  const second = core.apps.create({ name: 'Two' });
  core.usage.increment(first.id, 'sent', 3);
  core.usage.increment(second.id, 'sent', 4);
  const html = await (await get(base, '/', { jar })).text();
  assert.match(html, /across all 2 apps/, 'the chart says it is the total');
  assert.match(html, /table-stack/, 'the apps table has the card layout class');
  assert.match(html, /data-label="Slug"/);
  const appsHtml = await (await get(base, '/apps', { jar })).text();
  assert.match(appsHtml, /table-stack/);
  assert.match(html, /data-theme-toggle/, 'theme toggle is on every page');
});

test('the settings page refuses a private alert webhook', async (t) => {
  const { core } = await makeCore();
  const { base, close } = await startServer(core);
  t.after(close);
  const jar = cookieJar();
  await post(base, '/login', { user: 'admin', password: 'test-password-123' }, { jar });
  const page = await (await get(base, '/settings', { jar })).text();
  const csrf = extractCsrf(page);
  const bad = await post(base, '/settings', { _csrf: csrf, alertWebhookUrl: 'http://localhost:9000/hook' }, { jar });
  assert.equal(bad.status, 303);
  const where = bad.headers.get('location') || '';
  assert.match(decodeURIComponent(where.replace(/\+/g, ' ')), /public address/, 'the redirect carries the reason');
  const after = await (await get(base, where, { jar })).text();
  assert.match(after, /public address/);
  assert.equal(core.settings.get().alertWebhookUrl, '', 'nothing stored');
  const good = await post(base, '/settings', { _csrf: csrf, alertWebhookUrl: 'https://example.com/alerts', alertWebhookSecret: 'shh' }, { jar });
  assert.equal(good.status, 303);
  assert.equal(core.settings.get().alertWebhookUrl, 'https://example.com/alerts');
  assert.equal(core.settings.alertSecret(), 'shh', 'the secret is stored encrypted and reads back');
});
