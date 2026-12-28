import { randomToken, hmacHex, safeEqualDigest, newId } from '../lib/crypto.js';
import { serializeCookie } from '../lib/http.js';

const COOKIE_NAME = 'kg_session';
const TOKEN_PREFIX = 'kg1';

export function createSessions({ db, masterKey, config }) {
  const idleMs = config.session.idleMinutes * 60_000;
  const ttlMs = config.session.ttlMinutes * 60_000;

  function hashSecret(secret) {
    return hmacHex(masterKey, `session|${secret}`);
  }

  function create({ ip = '', userAgent = '', stage = 'password' } = {}) {
    const id = newId('ses');
    const secret = randomToken(32);
    const now = Date.now();
    const session = {
      id,
      hash: hashSecret(secret),
      stage,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + ttlMs,
      ip,
      userAgent: String(userAgent || '').slice(0, 200),
      revokedAt: null,
    };
    db.mutate((data) => {
      data.sessions.push(session);
      // keep the table bounded
      if (data.sessions.length > 500) data.sessions = data.sessions.slice(-500);
    });
    return { token: `${TOKEN_PREFIX}.${id}.${secret}`, session };
  }

  function parse(token) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;
    return { id: parts[1], secret: parts[2] };
  }

  function findRecord(id) {
    return db.data.sessions.find((s) => s.id === id) || null;
  }

  /** Returns a live session or null. Refreshes lastSeenAt at most once a minute. */
  function resolve(token) {
    const parsed = parse(token);
    if (!parsed) return null;
    const record = findRecord(parsed.id);
    if (!record) return null;
    if (record.revokedAt) return null;
    if (!safeEqualDigest(Buffer.from(record.hash, 'utf8'), Buffer.from(hashSecret(parsed.secret), 'utf8'))) return null;
    const now = Date.now();
    if (record.expiresAt <= now) return null;
    if (now - record.lastSeenAt > idleMs) return null;
    if (now - record.lastSeenAt > 60_000) {
      db.mutate(() => {
        record.lastSeenAt = now;
      });
    }
    return record;
  }

  function promote(session, stage = 'full') {
    db.mutate(() => {
      session.stage = stage;
      session.lastSeenAt = Date.now();
    });
    return session;
  }

  function revoke(token) {
    const parsed = parse(token);
    if (!parsed) return false;
    const record = findRecord(parsed.id);
    if (!record) return false;
    db.mutate(() => {
      record.revokedAt = Date.now();
    });
    return true;
  }

  function revokeAll() {
    db.mutate((data) => {
      const now = Date.now();
      for (const session of data.sessions) session.revokedAt = session.revokedAt || now;
    });
  }

  function cookie(token, maxAgeSeconds) {
    return serializeCookie(COOKIE_NAME, token, {
      maxAge: maxAgeSeconds,
      secure: config.cookieSecure,
      httpOnly: true,
      sameSite: 'Strict',
    });
  }

  function clearedCookie() {
    return serializeCookie(COOKIE_NAME, '', { maxAge: 0, secure: config.cookieSecure, httpOnly: true, sameSite: 'Strict' });
  }

  return { COOKIE_NAME, create, resolve, promote, revoke, revokeAll, cookie, clearedCookie, parse };
}
