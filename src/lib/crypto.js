import crypto from 'node:crypto';

const B64 = 'base64url';

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString(B64);
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString(B64)}`;
}

export function sha256(input) {
  return crypto.createHash('sha256').update(input).digest();
}

export function sha256Hex(input) {
  return sha256(input).toString('hex');
}

export function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

export function hmacB64(key, data) {
  return hmac(key, data).toString(B64);
}

export function hmacHex(key, data) {
  return hmac(key, data).toString('hex');
}

/** Constant-time string comparison that does not leak length through early exit. */
export function safeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  const len = Math.max(bufA.length, bufB.length, 1);
  const padA = Buffer.alloc(len);
  const padB = Buffer.alloc(len);
  bufA.copy(padA);
  bufB.copy(padB);
  return crypto.timingSafeEqual(padA, padB) && bufA.length === bufB.length;
}

/** Constant-time buffer comparison for equal-length digests. */
export function safeEqualDigest(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ─── Passwords: scrypt with per-hash salt ────────────────────────────────────
const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 10) {
    throw new Error('Password must be at least 10 characters');
  }
  if (password.length > 512) throw new Error('Password is too long');
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password.normalize('NFKC'), salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString(B64)}$${derived.toString(B64)}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nRaw, rRaw, pRaw, saltB64, hashB64] = parts;
  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  const expected = Buffer.from(hashB64, B64);
  let derived;
  try {
    derived = crypto.scryptSync(password.normalize('NFKC'), Buffer.from(saltB64, B64), expected.length, {
      N,
      r,
      p,
      maxmem: 128 * 1024 * 1024,
    });
  } catch {
    return false;
  }
  return safeEqualDigest(derived, expected);
}

// ─── AES-256-GCM for secrets at rest ─────────────────────────────────────────
export function encryptString(key, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString(B64)}.${tag.toString(B64)}.${ct.toString(B64)}`;
}

export function decryptString(key, payload) {
  const parts = String(payload || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], B64));
    decipher.setAuthTag(Buffer.from(parts[2], B64));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], B64)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

// ─── Base32 (RFC 4648, no padding) for TOTP secrets ──────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ─── TOTP (RFC 6238, SHA-1, 30s, 6 digits) ───────────────────────────────────
export const TOTP_STEP_SECONDS = 30;

export function totpCode(secretBuf, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = hmac(secretBuf, counter);
  const offset = digest[digest.length - 1] & 0x0f;
  const bin =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

/**
 * Verifies a TOTP code with a +/-1 step window and replay protection.
 * Returns { ok, step } where step is the matched counter for replay tracking.
 */
export function verifyTotp(secretBuf, code, { window = 1, now = Date.now(), lastStep = 0 } = {}) {
  const candidate = String(code || '').replace(/\D/g, '');
  if (candidate.length !== 6) return { ok: false };
  const current = Math.floor(now / 1000 / TOTP_STEP_SECONDS);
  let matched = null;
  for (let offset = -window; offset <= window; offset += 1) {
    const step = current + offset;
    if (safeEqual(totpCode(secretBuf, step), candidate)) matched = step;
  }
  if (matched === null) return { ok: false };
  if (matched <= lastStep) return { ok: false, replay: true };
  return { ok: true, step: matched };
}

export function otpauthUri({ secretBase32, account, issuer }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length <= 4) return '••••';
  return `${'•'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}
