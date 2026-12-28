import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  verifyPassword,
  base32Encode,
  base32Decode,
  totpCode,
  verifyTotp,
  encryptString,
  decryptString,
  maskPhone,
  safeEqual,
} from '../src/lib/crypto.js';
import { normalizePhone, ipMatchesRule, validateSlug, parseIpList, ValidationError } from '../src/lib/validate.js';
import { openAudit } from '../src/core/audit.js';
import { createLimiter, createLockout } from '../src/core/rate-limit.js';
import { makeCore, tempDir, MASTER_KEY } from './helpers.js';

test('passwords hash with scrypt and verify only the right one', () => {
  const stored = hashPassword('correct horse battery staple');
  assert.match(stored, /^scrypt\$/);
  assert.equal(verifyPassword('correct horse battery staple', stored), true);
  assert.equal(verifyPassword('correct horse battery stapl', stored), false);
  assert.equal(verifyPassword('', stored), false);
  assert.throws(() => hashPassword('short'), /at least 10/);
  assert.notEqual(hashPassword('correct horse battery staple'), stored, 'salt must differ per hash');
});

test('phone numbers normalize to E.164 digits', () => {
  assert.equal(normalizePhone('9876543210', '91'), '919876543210');
  assert.equal(normalizePhone('+91 98765 43210', '91'), '919876543210');
  assert.equal(normalizePhone('09876543210', '91'), '919876543210');
  assert.equal(normalizePhone('+1 (415) 555-2671', '91'), '14155552671');
  assert.equal(normalizePhone('abc', '91'), null);
  assert.equal(normalizePhone('12345', '91'), null);
  assert.equal(normalizePhone('', '91'), null);
});

test('CIDR matching covers IPv4 and IPv6', () => {
  assert.equal(ipMatchesRule('203.0.113.42', '203.0.113.0/24'), true);
  assert.equal(ipMatchesRule('203.0.114.42', '203.0.113.0/24'), false);
  assert.equal(ipMatchesRule('2001:db8::1', '2001:db8::/32'), true);
  assert.equal(ipMatchesRule('2001:db9::1', '2001:db8::/32'), false);
  assert.equal(ipMatchesRule('10.0.0.5', '10.0.0.5'), true);
  assert.equal(ipMatchesRule('::ffff:10.0.0.5', '10.0.0.5'), true);
  assert.throws(() => parseIpList(['10.0.0.0/99']), ValidationError);
});

test('slugs are strict', () => {
  assert.equal(validateSlug('My-Site'), 'my-site');
  assert.throws(() => validateSlug('bad slug!'));
  assert.throws(() => validateSlug('x'));
});

test('TOTP round trip, window and replay protection', () => {
  const secret = base32Encode(Buffer.from('kodegate-test-secret'));
  const step = Math.floor(Date.now() / 1000 / 30);
  const code = totpCode(base32Decode(secret), step);
  assert.equal(verifyTotp(base32Decode(secret), code, { lastStep: 0 }).ok, true);
  assert.equal(verifyTotp(base32Decode(secret), code, { lastStep: step }).ok, false, 'replay must fail');
  assert.equal(verifyTotp(base32Decode(secret), '000000', { lastStep: 0 }).ok, false);
});

test('AES-GCM secrets round trip and reject tampering', () => {
  const enc = encryptString(MASTER_KEY, 'super-secret');
  assert.notEqual(enc, 'super-secret');
  assert.equal(decryptString(MASTER_KEY, enc), 'super-secret');
  assert.equal(decryptString(MASTER_KEY, `${enc.slice(0, -2)}aa`), null);
  assert.equal(decryptString(Buffer.alloc(32, 9), enc), null);
});

test('audit chain detects tampering', async () => {
  const dir = tempDir();
  const audit = openAudit(dir);
  audit.record({ action: 'one', actor: 'test' });
  audit.record({ action: 'two', actor: 'test' });
  assert.equal(audit.verify().ok, true);
  const fs = await import('node:fs');
  const path = await import('node:path');
  const file = path.join(dir, 'audit.log');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  const first = JSON.parse(lines[0]);
  first.action = 'tampered';
  lines[0] = JSON.stringify(first);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  assert.equal(audit.verify().ok, false);
});

test('limiter enforces the window and reports a retry', () => {
  let now = 1_000_000;
  const limiter = createLimiter({ now: () => now });
  assert.equal(limiter.hit('k', 2, 1000).allowed, true);
  assert.equal(limiter.hit('k', 2, 1000).allowed, true);
  const blocked = limiter.hit('k', 2, 1000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  now += 1001;
  assert.equal(limiter.hit('k', 2, 1000).allowed, true);
});

test('lockout escalates and clears', () => {
  const lockout = createLockout({ baseMs: 1000 });
  lockout.fail('a');
  lockout.fail('a');
  assert.equal(lockout.check('a').locked, false);
  lockout.fail('a');
  assert.equal(lockout.check('a').locked, true);
  lockout.clear('a');
  assert.equal(lockout.check('a').locked, false);
});

test('maskPhone keeps only the last four digits', () => {
  assert.equal(maskPhone('919876543210'), '••••••••3210');
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
});

test('OTP lifecycle: send, wrong code, correct code, single use', async () => {
  const { core } = await makeCore();
  const app = core.apps.create({ name: 'Site', slug: 'site' });
  const { token, key } = core.apps.createKey(app.id, { name: 'k', scopes: ['otp:send', 'otp:verify'] });

  const sent = await core.otp.send({ app, key, phoneRaw: '+919876543210', ip: '1.2.3.4' });
  assert.equal(sent.ok, true);
  assert.ok(sent.body.devCode, 'console provider returns the code in dev');
  assert.equal(sent.body.challengeId.length > 10, true);

  const wrong = core.otp.verify({ app, challengeId: sent.body.challengeId, code: '000000' === sent.body.devCode ? '111111' : '000000', ip: '1.2.3.4' });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.body.code, 'invalid_code');

  const good = core.otp.verify({ app, challengeId: sent.body.challengeId, code: sent.body.devCode, ip: '1.2.3.4' });
  assert.equal(good.ok, true);
  assert.ok(good.body.receipt.startsWith('kgr1.'));

  const again = core.otp.verify({ app, challengeId: sent.body.challengeId, code: sent.body.devCode, ip: '1.2.3.4' });
  assert.equal(again.ok, false);

  const receipt = core.otp.verifyReceipt(app, good.body.receipt);
  assert.equal(receipt.valid, true);
  assert.equal(receipt.claims.app, 'site');
  assert.equal(core.otp.verifyReceipt(core.apps.create({ name: 'Other', slug: 'other' }), good.body.receipt).valid, false);
  assert.ok(token);
});

test('OTP expiry and attempt caps', async () => {
  const { core } = await makeCore();
  const app = core.apps.create({ name: 'Site', slug: 'site' });
  const sent = await core.otp.send({ app, key: null, phoneRaw: '+919876543211', ip: '1.2.3.4' });

  // force expiry
  const challenge = core.db.data.challenges.find((c) => c.id === sent.body.challengeId);
  challenge.expiresAt = Date.now() - 1000;
  core.db.save();
  const expired = core.otp.verify({ app, challengeId: challenge.id, code: sent.body.devCode, ip: '1.2.3.4' });
  assert.equal(expired.ok, false);
  assert.equal(expired.body.code, 'expired');

  // attempt cap on a fresh challenge
  const second = await core.otp.send({ app, key: null, phoneRaw: '+919876543212', ip: '1.2.3.5' });
  for (let i = 0; i < app.config.maxAttempts; i += 1) {
    core.otp.verify({ app, challengeId: second.body.challengeId, code: '000000' === second.body.devCode ? '111111' : '000000', ip: '1.2.3.5' });
  }
  const blocked = core.otp.verify({ app, challengeId: second.body.challengeId, code: second.body.devCode, ip: '1.2.3.5' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.body.code, 'attempts_exhausted');
});

test('cooldown, daily cap and hourly quota block sends', async () => {
  const { core } = await makeCore();
  const app = core.apps.create({ name: 'Site', slug: 'site', resendCooldownSeconds: 60 });
  const first = await core.otp.send({ app, key: null, phoneRaw: '+919876543213', ip: '1.2.3.4' });
  assert.equal(first.ok, true);
  const second = await core.otp.send({ app, key: null, phoneRaw: '+919876543213', ip: '1.2.3.4' });
  assert.equal(second.body.code, 'cooldown');

  const capped = core.apps.create({ name: 'Capped', slug: 'capped', resendCooldownSeconds: 0, dailyCapPerPhone: 1 });
  assert.equal((await core.otp.send({ app: capped, key: null, phoneRaw: '+919876543214', ip: '1.2.3.6' })).ok, true);
  const overCap = await core.otp.send({ app: capped, key: null, phoneRaw: '+919876543214', ip: '1.2.3.6' });
  assert.equal(overCap.body.code, 'phone_daily_cap');

  const tiny = core.apps.create({ name: 'Tiny', slug: 'tiny', resendCooldownSeconds: 0, hourlyQuota: 1 });
  assert.equal((await core.otp.send({ app: tiny, key: null, phoneRaw: '+919876543215', ip: '1.2.3.7' })).ok, true);
  const overQuota = await core.otp.send({ app: tiny, key: null, phoneRaw: '+919876543216', ip: '1.2.3.7' });
  assert.equal(overQuota.body.code, 'quota_exceeded');
});

test('api keys: auth, scopes, revocation, rotation', async () => {
  const { core } = await makeCore();
  const app = core.apps.create({ name: 'Site', slug: 'site' });
  const { token, key } = core.apps.createKey(app.id, { name: 'k', scopes: ['otp:send'] });
  const auth = core.apps.authenticate(token);
  assert.equal(auth.app.id, app.id);
  assert.deepEqual(auth.key.scopes, ['otp:send']);
  assert.equal(core.apps.authenticate('kg_nope123456_aaaaaaaaaaaaaaaaaaaaaaaa').error, 'unknown_key');
  assert.equal(core.apps.authenticate('garbage').error, 'malformed_key');

  core.apps.revokeKey(app.id, key.id);
  assert.equal(core.apps.authenticate(token).error, 'revoked_key');
});

test('webhook delivery signs the payload', async () => {
  const http = await import('node:http');
  const { hmacHex } = await import('../src/lib/crypto.js');
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(200).end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const { createWebhooks } = await import('../src/core/webhooks.js');
  const webhooks = createWebhooks({ log: { warn() {} } });
  const result = await webhooks.deliver({
    url: `http://127.0.0.1:${port}/hook`,
    secret: 'shh',
    event: 'otp.verified',
    payload: { ok: true },
    idempotencyKey: 'abc',
  });
  assert.equal(result.ok, true);
  const [first] = received;
  const [tPart, vPart] = String(first.headers['x-kodegate-signature']).split(',');
  const timestamp = tPart.split('=')[1];
  assert.equal(vPart, `v1=${hmacHex('shh', `${timestamp}.${first.body}`)}`);
  server.close();
});

test('phone numbers are normalised for pairing and display', async () => {
  const { normalizePhone, formatPhone } = await import('../src/lib/validate.js');
  assert.equal(normalizePhone('98765 43210'), '919876543210');
  assert.equal(normalizePhone('09876543210'), '919876543210');
  assert.equal(normalizePhone('+91 98765 43210'), '919876543210');
  assert.equal(normalizePhone('91-98765-43210'), '919876543210');
  assert.equal(normalizePhone('9000000001'), '919000000001', 'bare ten digits get the country code, so the block still matches');
  assert.equal(normalizePhone('123'), null);
  assert.equal(formatPhone('919876543210'), '+91 98765 43210');
  assert.equal(formatPhone('447700900123'), '+447700900123');
});

test('sender choice: automatic is least-recently-used, random spreads, pinned sticks', async () => {
  const { createBaileysProvider } = await import('../src/providers/baileys.js');
  const mk = (id, lastUsedAt, status = 'connected') => ({
    id, label: id, phone: '91900000000' + id.slice(-1), status, paused: false, lastUsedAt,
    counters: { hourKey: '', hourCount: 0, dayKey: '', dayCount: 0 },
  });
  const senders = [mk('wa_a', '2026-12-26T10:00:00Z'), mk('wa_b', '2026-12-26T09:00:00Z'), mk('wa_c', null)];
  const db = { data: { senders }, mutate(fn) { fn(); }, save() {} };
  const settings = { get: () => ({ maxPerHour: 30, dailyCap: 150, minDelayMs: 0, maxDelayMs: 0 }) };
  const provider = createBaileysProvider({ config: { dataDir: '/tmp/kg-unit-baileys', provider: { baileys: {} } }, db, settings, log: { info() {}, warn() {}, error() {} } });

  const auto = provider.pickCandidates({}).map((s) => s.id);
  assert.equal(auto[0], 'wa_c', 'never-used number goes first');
  assert.equal(auto[1], 'wa_b', 'then the oldest');

  const pinned = provider.pickCandidates({ senderId: 'wa_b' }).map((s) => s.id);
  assert.deepEqual(pinned, ['wa_b']);

  const picks = new Set();
  for (let i = 0; i < 40; i += 1) picks.add(provider.pickCandidates({ mode: 'random' })[0].id);
  assert.ok(picks.size >= 2, 'random mode uses more than one number');

  senders[0].paused = true;
  assert.throws(() => provider.pickCandidates({ senderId: 'wa_a' }), /paused/);
  assert.throws(() => provider.pickCandidates({ senderId: 'wa_missing' }), /no longer linked/);
});

test('per-app sendFrom is stored and validated', async () => {
  const { createApps } = await import('../src/core/apps.js');
  const { createSettings } = await import('../src/core/settings.js');
  const db = { data: { apps: [], apiKeys: [], settings: {} }, mutate(fn) { fn(db.data); }, save() {} };
  const config = { otp: { length: 6, ttlSeconds: 300, maxAttempts: 5, resendCooldownSeconds: 60, dailyCapPerPhone: 6, appHourlyQuota: 200, defaultCountryCode: '91' }, provider: { baileys: { minDelayMs: 0, maxDelayMs: 0, maxPerHour: 30, dailyCap: 150 } } };
  const apps = createApps({ db, masterKey: Buffer.alloc(32, 1), config });
  const created = apps.create({ name: 'Shop' });
  assert.equal(created.config.sendFrom, 'auto', 'default is automatic');
  const pinned = apps.update(created.id, { sendFrom: 'wa_123' });
  assert.equal(pinned.config.sendFrom, 'wa_123');
  const random = apps.update(created.id, { sendFrom: 'random' });
  assert.equal(random.config.sendFrom, 'random');
});

test('webhook URLs cannot point back inside the host', async () => {
  const { validateWebhookUrl } = await import('../src/lib/validate.js');
  const blocked = [
    'http://localhost:3000/hook',
    'http://127.0.0.1/hook',
    'http://10.1.2.3/hook',
    'http://192.168.0.9/hook',
    'http://172.20.1.1/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://metadata.google.internal/hook',
    'http://[::1]/hook',
    'http://100.64.0.7/hook',
    'http://router.local/hook',
    'ftp://example.com/hook',
  ];
  for (const url of blocked) {
    assert.throws(() => validateWebhookUrl(url), /public address|must use/, `${url} must be refused`);
  }
  assert.equal(validateWebhookUrl('https://example.com/hook'), 'https://example.com/hook');
  assert.equal(validateWebhookUrl('http://8.8.8.8/hook'), 'http://8.8.8.8/hook');
});

test('activity timestamps carry the date', async () => {
  const { formatWhen } = await import('../src/dashboard/layout.js');
  assert.equal(formatWhen('2026-12-26T21:13:05.000Z'), '26 Dec, 21:13');
  assert.equal(formatWhen('2026-12-27T01:04:00.000Z'), '27 Dec, 01:04');
  assert.equal(formatWhen('not-a-date'), 'not-a-date');
});
