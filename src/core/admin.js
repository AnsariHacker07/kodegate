import {
  hashPassword,
  verifyPassword,
  randomToken,
  safeEqual,
  safeEqualDigest,
  encryptString,
  decryptString,
  base32Encode,
  base32Decode,
  verifyTotp,
  hmacHex,
  sha256Hex,
} from '../lib/crypto.js';

const RECOVERY_CODE_COUNT = 8;

export function createAdmin({ db, masterKey, config }) {
  function get() {
    return db.data.admin;
  }

  function bootstrap() {
    if (db.data.admin) return { created: false };
    const password = config.admin.bootstrapPassword;
    if (!password) return { created: false };
    if (password.length < 12) {
      throw new Error('ADMIN_PASSWORD must be at least 12 characters');
    }
    const admin = {
      user: config.admin.user,
      passwordHash: hashPassword(password),
      totp: null,
      recoveryCodes: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      passwordChangedAt: new Date().toISOString(),
    };
    db.mutate((data) => {
      data.admin = admin;
    });
    return { created: true };
  }

  function checkPassword(user, password) {
    const admin = get();
    if (!admin) return false;
    const userOk = safeEqual(String(user || '').toLowerCase(), String(admin.user || '').toLowerCase());
    const passOk = verifyPassword(String(password || ''), admin.passwordHash);
    return userOk && passOk;
  }

  function totpEnabled() {
    const totp = get()?.totp;
    return Boolean(totp?.secretEnc && !totp.pending);
  }

  function checkTotp(code) {
    const admin = get();
    if (!admin?.totp?.secretEnc || admin.totp.pending) return { ok: false, reason: 'totp_not_enabled' };
    const secret = decryptString(masterKey, admin.totp.secretEnc);
    if (!secret) return { ok: false, reason: 'secret_unreadable' };
    const result = verifyTotp(base32Decode(secret), code, { lastStep: admin.totp.lastStep || 0 });
    if (!result.ok) return { ok: false, reason: result.replay ? 'replay' : 'invalid' };
    db.mutate(() => {
      admin.totp.lastStep = result.step;
      admin.totp.lastUsedAt = new Date().toISOString();
    });
    return { ok: true };
  }

  function beginTotpEnrollment() {
    const secret = base32Encode(requireRandom(20));
    db.mutate(() => {
      const admin = get();
      admin.totp = { secretEnc: encryptString(masterKey, secret), pending: true, lastStep: 0, createdAt: new Date().toISOString() };
    });
    return secret;
  }

  function confirmTotpEnrollment(code) {
    const admin = get();
    if (!admin?.totp?.secretEnc || !admin.totp.pending) return { ok: false, reason: 'not_pending' };
    const secret = decryptString(masterKey, admin.totp.secretEnc);
    const result = verifyTotp(base32Decode(secret), code, { lastStep: admin.totp.lastStep || 0 });
    if (!result.ok) return { ok: false, reason: 'invalid' };
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => randomToken(9).replace(/[-_]/g, '').slice(0, 10));
    db.mutate(() => {
      admin.totp.pending = false;
      admin.totp.enabledAt = new Date().toISOString();
      admin.totp.lastStep = result.step;
      admin.recoveryCodes = codes.map((c) => ({ hash: recoveryHash(c), usedAt: null }));
    });
    return { ok: true, recoveryCodes: codes };
  }

  function disableTotp(password, code) {
    if (!checkPassword(get()?.user, password)) return { ok: false, reason: 'bad_password' };
    const admin = get();
    const secret = decryptString(masterKey, admin.totp?.secretEnc || '');
    if (secret) {
      const result = verifyTotp(base32Decode(secret), code, { lastStep: admin.totp.lastStep || 0 });
      if (!result.ok) return { ok: false, reason: 'bad_totp' };
    }
    db.mutate(() => {
      admin.totp = null;
      admin.recoveryCodes = [];
    });
    return { ok: true };
  }

  function recoveryHash(code) {
    return hmacHex(masterKey, `recovery|${String(code).replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}`);
  }

  function consumeRecoveryCode(code) {
    const admin = get();
    if (!admin?.recoveryCodes?.length) return false;
    const hash = recoveryHash(code);
    const match = admin.recoveryCodes.find((c) => !c.usedAt && safeEqualDigest(Buffer.from(c.hash, 'utf8'), Buffer.from(hash, 'utf8')));
    if (!match) return false;
    db.mutate(() => {
      match.usedAt = new Date().toISOString();
    });
    return true;
  }

  function changePassword(currentPassword, nextPassword) {
    const admin = get();
    if (!admin) return { ok: false, reason: 'no_admin' };
    if (!checkPassword(admin.user, currentPassword)) return { ok: false, reason: 'bad_password' };
    if (String(nextPassword).length < 12) return { ok: false, reason: 'too_short' };
    db.mutate(() => {
      admin.passwordHash = hashPassword(nextPassword);
      admin.passwordChangedAt = new Date().toISOString();
      admin.updatedAt = new Date().toISOString();
    });
    return { ok: true };
  }

  function fingerprint() {
    const admin = get();
    if (!admin) return null;
    return sha256Hex(`${admin.passwordHash}|${admin.totp?.secretEnc || ''}`).slice(0, 12);
  }

  return {
    get,
    bootstrap,
    checkPassword,
    totpEnabled,
    checkTotp,
    beginTotpEnrollment,
    confirmTotpEnrollment,
    disableTotp,
    consumeRecoveryCode,
    changePassword,
    fingerprint,
  };
}

function requireRandom(bytes) {
  // local import to keep the module surface small
  return Buffer.from(randomToken(bytes), 'base64url').subarray(0, bytes);
}
