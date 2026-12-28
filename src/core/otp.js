import { randomInt } from 'node:crypto';
import { randomToken, hmacHex, hmacB64, safeEqualDigest, maskPhone } from '../lib/crypto.js';
import { normalizePhone } from '../lib/validate.js';

const RECEIPT_TTL_MS = 24 * 3600 * 1000;

export function createOtpService({ db, masterKey, config, limiter, lockout, apps, provider, webhooks, audit, usage }) {
  function phoneHash(phone) {
    return hmacHex(masterKey, `phone|${phone}`);
  }

  function receiptKey(appId) {
    return hmacHex(masterKey, `receipt|${appId}`);
  }

  function challengeHash(appId, challengeId, ph, code) {
    return hmacB64(masterKey, `otp|${appId}|${challengeId}|${ph}|${code}`);
  }

  function generateCode(length) {
    return Array.from({ length }, () => randomInt(0, 10)).join('');
  }

  function applySpintax(text) {
    let out = String(text);
    for (let pass = 0; pass < 5; pass += 1) {
      const next = out.replace(/\{([^{}]*\|[^{}]*)\}/g, (_match, group) => {
        const options = group.split('|').map((part) => part.trim()).filter(Boolean);
        return options.length ? options[randomInt(0, options.length)] : '';
      });
      if (next === out) break;
      out = next;
    }
    return out;
  }

  const INTRO_VARIANTS = ['verification code', 'security code', 'login code', 'one-time code'];
  const FOOTNOTE_VARIANTS = [
    'If you did not ask for it, ignore this message.',
    'Did not request it? Ignore this message.',
    'Not you? You can ignore this message safely.',
    'If this was not you, just ignore it.',
  ];

  /** Rotates our own default wording, the same idea as the original's variants. */
  function varyWording(text) {
    let out = text;
    if (out.includes('verification code')) {
      const pick = INTRO_VARIANTS[randomInt(0, INTRO_VARIANTS.length)];
      out = out.replace('verification code', pick);
    }
    if (out.includes('If you did not ask for it, ignore this message.')) {
      const pick = FOOTNOTE_VARIANTS[randomInt(0, FOOTNOTE_VARIANTS.length)];
      out = out.replace('If you did not ask for it, ignore this message.', pick);
    }
    return out;
  }

  function formatCode(code, style, bold) {
    let shown = String(code);
    if (style === 'grouped') {
      if (shown.length === 6) shown = `${shown.slice(0, 3).split('').join(' ')}  ${shown.slice(3).split('').join(' ')}`;
      else if (shown.length === 4) shown = `${shown.slice(0, 2).split('').join(' ')}  ${shown.slice(2).split('').join(' ')}`;
      else shown = shown.split('').join(' ');
    } else if (style === 'spaced') {
      shown = shown.split('').join(' ');
    }
    return bold ? `*${shown}*` : shown;
  }

  function render(app, code) {
    const spaced = code.split('').join(' ');
    const vary = db.data.settings?.spintaxEnabled !== false;
    const template = vary ? varyWording(applySpintax(app.config.template)) : String(app.config.template);
    return template
      .replaceAll('{{app}}', app.name)
      .replaceAll('{{otp}}', formatCode(code, app.config.otpStyle, app.config.boldOtp))
      .replaceAll('{{otpSpaced}}', spaced)
      .replaceAll('{{minutes}}', String(Math.max(1, Math.round(app.config.ttlSeconds / 60))));
  }

  function fail(status, error, extra = {}) {
    return { ok: false, status, body: { ok: false, error, ...extra } };
  }

  async function send({ app, key, phoneRaw, ip, idempotencyKey, source = 'api' }) {
    const phone = normalizePhone(phoneRaw, app.config.defaultCountryCode);
    if (!phone) return fail(400, 'A valid phone number in E.164 format is required.', { code: 'invalid_phone' });

    // Never attempt a send when there is no working channel: say so plainly instead.
    if (typeof provider.ready === 'function') {
      const ready = await provider.ready();
      if (!ready) {
        return fail(503, 'No WhatsApp number is linked yet. Open WhatsApp in the dashboard, add a number and scan the QR code, then try again.', {
          code: 'no_sender',
        });
      }
    }

    if (idempotencyKey) {
      const cacheKey = `${app.id}:${idempotencyKey}`;
      const cached = db.data.idempotency[cacheKey];
      if (cached && cached.expiresAt > Date.now()) {
        return { ok: true, status: cached.status, body: { ...cached.body, replayed: true } };
      }
    }

    const ph = phoneHash(phone);
    const cooldown = limiter.hit(`cooldown:${app.id}:${ph}`, 1, app.config.resendCooldownSeconds * 1000);
    if (!cooldown.allowed) {
      return fail(429, 'An OTP was just sent to this number. Wait before requesting another.', {
        code: 'cooldown',
        retryAfter: cooldown.retryAfterSeconds,
      });
    }

    const perIp = limiter.hit(`send:ip:${ip}`, 30, 3600_000);
    if (!perIp.allowed) return fail(429, 'Too many OTP requests from this IP.', { code: 'ip_rate_limited', retryAfter: perIp.retryAfterSeconds });

    if (key) {
      const perKey = limiter.hit(`send:key:${key.id}`, 60, 60_000);
      if (!perKey.allowed) return fail(429, 'This API key is sending too fast.', { code: 'key_rate_limited', retryAfter: perKey.retryAfterSeconds });
    }

    const hourCount = usage.current(app.id).hour.sent || 0;
    if (hourCount >= app.config.hourlyQuota) {
      return fail(429, 'This app reached its hourly OTP quota.', { code: 'quota_exceeded' });
    }

    if (usage.phoneCount(ph) >= app.config.dailyCapPerPhone) {
      return fail(429, 'This number reached its daily OTP limit.', { code: 'phone_daily_cap' });
    }

    const code = generateCode(app.config.otpLength);
    const challengeId = randomToken(12);
    const now = Date.now();
    const challenge = {
      id: challengeId,
      appId: app.id,
      phoneHash: ph,
      phoneLast4: phone.slice(-4),
      hash: challengeHash(app.id, challengeId, ph, code),
      attempts: 0,
      createdAt: now,
      expiresAt: now + app.config.ttlSeconds * 1000,
      usedAt: null,
      ip,
      source,
      purpose: '',
    };

    db.mutate((data) => {
      data.challenges.push(challenge);
    });

    const text = render(app, code);
    const sendFrom = app.config.sendFrom || 'auto';
    const pinned = sendFrom === 'auto' || sendFrom === 'random' ? null : sendFrom;
    let delivery;
    try {
      delivery = await provider.send({ to: phone, text, otp: code, app, senderId: pinned, mode: sendFrom === 'random' ? 'random' : 'auto' });
    } catch (err) {
      db.mutate((data) => {
        data.challenges = data.challenges.filter((c) => c.id !== challengeId);
      });
      usage.increment(app.id, 'failed');
      db.save();
      audit.record({ actor: `key:${key?.id || 'admin'}`, action: 'otp.send_failed', target: app.slug, detail: err.message, ip });
      if (err.code === 'sender_unavailable' || err.code === 'sender_missing') {
        return fail(503, err.message, { code: err.code });
      }
      return fail(502, `Could not deliver the OTP on WhatsApp: ${err.message}`, { code: 'delivery_failed' });
    }

    // Which number actually sent it, so the activity log can show it.
    db.mutate((data) => {
      const stored = data.challenges.find((c) => c.id === challengeId);
      if (stored) {
        stored.senderId = delivery?.senderId || null;
        stored.senderLabel = delivery?.senderLabel || null;
      }
    });

    usage.increment(app.id, 'sent');
    usage.bumpPhone(ph);
    db.save();
    audit.record({
      actor: `key:${key?.id || 'admin'}`,
      action: 'otp.sent',
      target: `${app.slug} ${maskPhone(phone)}`,
      detail: `channel=${delivery.channel || provider.name}${delivery.senderLabel ? ` sender=${delivery.senderLabel}` : ''}`,
      ip,
    });

    if (app.config.webhook.enabled && app.config.webhook.onSend) {
      webhooks
        .deliver({
          url: app.config.webhook.url,
          secret: apps.webhookSecret(app),
          event: 'otp.sent',
          payload: { app: app.slug, challengeId, phone: maskPhone(phone), expiresIn: app.config.ttlSeconds },
          idempotencyKey: challengeId,
        })
        .catch(() => {});
    }

    const body = {
      ok: true,
      challengeId,
      ...(provider.name === 'console' && !config.isProduction ? { devCode: code } : {}),
      channel: delivery.channel || provider.name,
      expiresIn: app.config.ttlSeconds,
      attemptsAllowed: app.config.maxAttempts,
      message: `OTP sent to ${maskPhone(phone)}.`,
    };
    if (idempotencyKey) {
      db.mutate((data) => {
        data.idempotency[`${app.id}:${idempotencyKey}`] = { status: 200, body, expiresAt: Date.now() + 10 * 60_000 };
      });
    }
    return { ok: true, status: 200, body };
  }

  function verify({ app, challengeId, code, ip }) {
    if (typeof challengeId !== 'string' || challengeId.length < 8) {
      return fail(400, 'A challengeId from the send response is required.', { code: 'invalid_challenge' });
    }
    const candidate = String(code ?? '').replace(/\D/g, '');
    if (candidate.length !== app.config.otpLength) {
      return fail(400, 'Enter the code exactly as received.', { code: 'invalid_code_format' });
    }

    const perIp = limiter.hit(`verify:ip:${ip}`, 120, 3600_000);
    if (!perIp.allowed) return fail(429, 'Too many verification attempts from this IP.', { code: 'ip_rate_limited' });

    const challenge = db.data.challenges.find((c) => c.id === challengeId && c.appId === app.id);
    if (!challenge) return fail(404, 'That challenge is unknown, expired or already used.', { code: 'challenge_not_found' });
    if (challenge.usedAt) return fail(409, 'That code was already used.', { code: 'already_used' });
    if (challenge.expiresAt <= Date.now()) {
      db.mutate((data) => {
        data.challenges = data.challenges.filter((c) => c.id !== challengeId);
      });
      return fail(410, 'That code expired. Request a new one.', { code: 'expired' });
    }
    if (challenge.attempts >= app.config.maxAttempts) {
      db.mutate((data) => {
        data.challenges = data.challenges.filter((c) => c.id !== challengeId);
      });
      return fail(429, 'Too many wrong attempts. Request a new code.', { code: 'attempts_exhausted' });
    }

    const expected = Buffer.from(challenge.hash, 'utf8');
    const actual = Buffer.from(challengeHash(app.id, challenge.id, challenge.phoneHash, candidate), 'utf8');
    if (!safeEqualDigest(actual, expected)) {
      const attempts = challenge.attempts + 1;
      db.mutate(() => {
        challenge.attempts = attempts;
      });
      lockout.fail(`otp:${challengeId}`);
      const left = Math.max(0, app.config.maxAttempts - attempts);
      usage.increment(app.id, 'failed');
      db.save();
      audit.record({ actor: 'api', action: 'otp.verify_failed', target: `${app.slug} ****${challenge.phoneLast4}`, detail: `attempt ${attempts}`, ip });
      return fail(400, 'That code is not correct.', { code: 'invalid_code', attemptsLeft: left });
    }

    const now = Date.now();
    db.mutate((data) => {
      challenge.usedAt = now;
      data.challenges = data.challenges.filter((c) => c.id !== challengeId);
    });
    usage.increment(app.id, 'verified');
    db.save();
    lockout.clear(`otp:${challengeId}`);
    audit.record({ actor: 'api', action: 'otp.verified', target: `${app.slug} ****${challenge.phoneLast4}`, detail: 'single use consumed', ip });

    const receipt = signReceipt(app, challenge);

    if (app.config.webhook.enabled && app.config.webhook.onVerify) {
      webhooks
        .deliver({
          url: app.config.webhook.url,
          secret: apps.webhookSecret(app),
          event: 'otp.verified',
          payload: { app: app.slug, challengeId: challenge.id, phone: `****${challenge.phoneLast4}`, receipt: receipt.token },
          idempotencyKey: challenge.id,
        })
        .catch(() => {});
    }

    return {
      ok: true,
      status: 200,
      body: { ok: true, verified: true, receipt: receipt.token, receiptExpiresAt: receipt.expiresAt, app: app.slug },
    };
  }

  function signReceipt(app, challenge) {
    const payload = Buffer.from(
      JSON.stringify({
        v: 1,
        app: app.slug,
        ch: challenge.id,
        ph: challenge.phoneHash.slice(0, 16),
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor((Date.now() + RECEIPT_TTL_MS) / 1000),
      })
    ).toString('base64url');
    const signature = hmacB64(receiptKey(app.id), payload);
    return { token: `kgr1.${payload}.${signature}`, expiresAt: new Date(Date.now() + RECEIPT_TTL_MS).toISOString() };
  }

  function verifyReceipt(app, token) {
    if (typeof token !== 'string') return { valid: false, reason: 'malformed' };
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'kgr1') return { valid: false, reason: 'malformed' };
    const expected = Buffer.from(hmacB64(receiptKey(app.id), parts[1]), 'utf8');
    const actual = Buffer.from(parts[2], 'utf8');
    if (!safeEqualDigest(actual, expected)) return { valid: false, reason: 'bad_signature' };
    let claims;
    try {
      claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return { valid: false, reason: 'malformed' };
    }
    if (claims.app !== app.slug) return { valid: false, reason: 'wrong_app' };
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) return { valid: false, reason: 'expired' };
    return { valid: true, claims };
  }

  return { send, verify, verifyReceipt, render, phoneHash, signReceipt };
}
