import { hmacB64, safeEqual } from '../lib/crypto.js';
import { redirect, sendJson } from '../lib/http.js';

export function createGuard({ sessions, admin, masterKey, limiter, lockout, audit, config }) {
  function csrfFor(session) {
    return hmacB64(masterKey, `csrf|${session.id}`).slice(0, 43);
  }

  function sessionFrom(ctx) {
    const token = ctx.cookies[sessions.COOKIE_NAME];
    if (!token) return null;
    return sessions.resolve(token);
  }

  /** Page guard: redirects to /login when there is no usable session. */
  function requirePage(ctx, { full = true } = {}) {
    const session = sessionFrom(ctx);
    if (!session) {
      redirect(ctx.res, '/login');
      return null;
    }
    if (full && session.stage !== 'full') {
      redirect(ctx.res, '/login/totp');
      return null;
    }
    ctx.session = session;
    ctx.csrf = csrfFor(session);
    return session;
  }

  /** API guard: JSON 401 instead of a redirect. */
  function requireApi(ctx, { full = true } = {}) {
    const session = sessionFrom(ctx);
    if (!session || (full && session.stage !== 'full')) {
      sendJson(ctx.res, 401, { ok: false, error: 'Sign in first.', code: 'unauthenticated' });
      return null;
    }
    ctx.session = session;
    ctx.csrf = csrfFor(session);
    return session;
  }

  function sameOrigin(ctx) {
    const origin = ctx.req.headers.origin;
    const site = ctx.req.headers['sec-fetch-site'];
    if (site && !['same-origin', 'same-site', 'none'].includes(site)) return false;
    // Browsers send `Origin: null` for form posts from a page with a no-referrer
    // policy; the session-bound CSRF token is the real check in that case.
    if (!origin || origin === 'null') return true;
    try {
      const parsed = new URL(origin);
      const host = String(ctx.req.headers.host || '');
      if (parsed.host === host) return true;
      return config.allowedOrigins.includes(origin.replace(/\/+$/, ''));
    } catch {
      return false;
    }
  }

  /** CSRF: same-origin check plus a session-bound token in the form or X-CSRF-Token header. */
  function checkCsrf(ctx) {
    if (!sameOrigin(ctx)) return false;
    if (!ctx.session) return false;
    const provided = String(ctx.body?._csrf || ctx.req.headers['x-csrf-token'] || '');
    if (!provided) return false;
    return safeEqual(provided, csrfFor(ctx.session));
  }

  function rejectCsrf(ctx, { json = false } = {}) {
    if (json) sendJson(ctx.res, 403, { ok: false, error: 'Your session token expired. Reload the page.', code: 'csrf' });
    else redirect(ctx.res, '/?err=Your+session+token+expired.+Reload+and+try+again.');
  }

  const loginLimiter = (ip) => limiter.hit(`login:ip:${ip}`, 20, 15 * 60_000);

  function login({ user, password, ip, userAgent }) {
    const perIp = loginLimiter(ip);
    if (!perIp.allowed) return { ok: false, reason: 'rate_limited', retryAfter: perIp.retryAfterSeconds };
    const perUser = lockout.check(`login:${String(user || '').toLowerCase()}`);
    if (perUser.locked) return { ok: false, reason: 'locked', retryAfter: perUser.retryAfterSeconds };
    if (!admin.get()) return { ok: false, reason: 'no_admin' };
    if (!admin.checkPassword(user, password)) {
      lockout.fail(`login:${String(user || '').toLowerCase()}`);
      audit.record({ actor: 'anonymous', action: 'admin.login_failed', target: String(user || '').slice(0, 40), detail: 'wrong credentials', ip });
      return { ok: false, reason: 'bad_credentials' };
    }
    lockout.clear(`login:${String(user || '').toLowerCase()}`);
    if (admin.totpEnabled()) {
      const session = sessions.create({ ip, userAgent, stage: 'password' });
      audit.record({ actor: 'admin', action: 'admin.password_ok', target: 'login', detail: 'awaiting TOTP', ip });
      return { ok: true, needTotp: true, token: session.token };
    }
    const session = sessions.create({ ip, userAgent, stage: 'full' });
    audit.record({ actor: 'admin', action: 'admin.login', target: 'dashboard', detail: 'password only', ip });
    return { ok: true, needTotp: false, token: session.token };
  }

  function completeTotp({ session, code, ip }) {
    const perSession = lockout.check(`totp:${session.id}`);
    if (perSession.locked) return { ok: false, reason: 'locked', retryAfter: perSession.retryAfterSeconds };
    const result = admin.checkTotp(code);
    if (result.ok) {
      lockout.clear(`totp:${session.id}`);
      sessions.promote(session, 'full');
      audit.record({ actor: 'admin', action: 'admin.login', target: 'dashboard', detail: 'password + TOTP', ip });
      return { ok: true };
    }
    lockout.fail(`totp:${session.id}`);
    return { ok: false, reason: result.reason };
  }

  return { requirePage, requireApi, checkCsrf, rejectCsrf, login, completeTotp, csrfFor, sessionFrom };
}
