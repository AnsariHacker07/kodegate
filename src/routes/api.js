import { sendJson } from '../lib/http.js';
import { ipAllowed } from '../lib/validate.js';

function bearer(req) {
  const header = String(req.headers.authorization || '');
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return '';
}

export function registerApiRoutes(router, core) {
  const { apps, otp, usage, settings, provider, config } = core;

  function health(_ctx, res) {
    const status = provider.status();
    sendJson(res, 200, {
      ok: true,
      service: 'kodegate',
      version: '1.0.0',
      provider: status.name,
      whatsappReady: Boolean(status.ready),
      detail: status.detail,
    });
  }

  router.get('/health', (ctx) => health(ctx, ctx.res));
  router.get('/api/health', (ctx) => health(ctx, ctx.res));

  /** Authenticates the API key and applies IP allowlists. Returns the app or sends the error. */
  function auth(ctx, { scope, slug } = {}) {
    const { req, res, ip } = ctx;
    const token = String(req.headers['x-api-key'] || '') || bearer(req);
    const result = apps.authenticate(token);
    if (result.error) {
      const messages = {
        missing_key: 'Provide an API key in x-api-key or Authorization: Bearer.',
        malformed_key: 'That API key is not in the expected format.',
        unknown_key: 'That API key is not recognised.',
        revoked_key: 'That API key was revoked.',
        bad_key: 'That API key is not valid.',
        app_disabled: 'The app for this key is disabled.',
      };
      sendJson(res, 401, { ok: false, error: messages[result.error] || 'Unauthorized.', code: result.error });
      return null;
    }
    if (slug && result.app.slug !== slug) {
      sendJson(res, 403, { ok: false, error: 'This API key does not belong to that app.', code: 'wrong_app' });
      return null;
    }
    if (scope && !result.key.scopes.includes(scope)) {
      sendJson(res, 403, { ok: false, error: `This key is missing the ${scope} scope.`, code: 'missing_scope' });
      return null;
    }
    const global = settings.get();
    if (global.ipAllowlistEnabled && !ipAllowed(ip, global.ipAllowlist)) {
      sendJson(res, 403, { ok: false, error: 'Your IP is not allowed by this gateway.', code: 'ip_blocked' });
      return null;
    }
    if (!ipAllowed(ip, result.app.config.ipAllowlist)) {
      sendJson(res, 403, { ok: false, error: 'Your IP is not allowed for this app.', code: 'ip_blocked' });
      return null;
    }
    return result;
  }

  async function handleSend(ctx, { slug } = {}) {
    const authResult = auth(ctx, { scope: 'otp:send', slug });
    if (!authResult) return;
    const idempotencyKey = String(ctx.req.headers['idempotency-key'] || '').slice(0, 100) || null;
    const result = await otp.send({
      app: authResult.app,
      key: authResult.key,
      phoneRaw: ctx.body.phone,
      ip: ctx.ip,
      idempotencyKey,
    });
    if (result.ok) {
      sendJson(ctx.res, result.status, { ...result.body, app: authResult.app.slug, messageId: result.body.challengeId });
      return;
    }
    if (result.body.retryAfter) ctx.res.setHeader('Retry-After', String(result.body.retryAfter));
    sendJson(ctx.res, result.status, result.body);
  }

  async function handleVerify(ctx, { slug } = {}) {
    const authResult = auth(ctx, { scope: 'otp:verify', slug });
    if (!authResult) return;
    const challengeId = ctx.body.challengeId || ctx.body.requestId || ctx.body.id;
    const result = otp.verify({ app: authResult.app, challengeId, code: ctx.body.otp ?? ctx.body.code, ip: ctx.ip });
    sendJson(ctx.res, result.status, result.body);
  }

  // New, explicit surface
  router.post('/api/v1/otp/send', (ctx) => handleSend(ctx));
  router.post('/api/v1/otp/verify', (ctx) => handleVerify(ctx));

  // Compatibility aliases for the common OTP-gateway API shape
  router.post('/api/v1/send-otp', (ctx) => handleSend(ctx));
  router.post('/api/v1/verify-otp', (ctx) => handleVerify(ctx));
  router.post('/api/v1/apps/:slug/send-otp', (ctx) => handleSend(ctx, { slug: ctx.params.slug }));
  router.post('/api/v1/apps/:slug/verify-otp', (ctx) => handleVerify(ctx, { slug: ctx.params.slug }));

  router.post('/api/v1/otp/receipts/verify', (ctx) => {
    const authResult = auth(ctx, { scope: 'otp:verify' });
    if (!authResult) return;
    const result = otp.verifyReceipt(authResult.app, ctx.body.receipt);
    sendJson(ctx.res, result.valid ? 200 : 400, { ok: result.valid, valid: result.valid, ...(result.valid ? { claims: result.claims } : { reason: result.reason }) });
  });

  router.get('/api/v1/usage', (ctx) => {
    const authResult = auth(ctx, { scope: 'usage:read' });
    if (!authResult) return;
    const app = authResult.app;
    sendJson(ctx.res, 200, {
      ok: true,
      app: app.slug,
      current: usage.current(app.id),
      totals: usage.totals(app.id),
      series: usage.series(app.id, 14),
      quota: { hourly: app.config.hourlyQuota, dailyPerPhone: app.config.dailyCapPerPhone },
    });
  });

  // Development helper: shows the last OTP in console mode so the flow can be tested without WhatsApp.
  router.get('/api/v1/dev/last-code', (ctx) => {
    if (config.isProduction || provider.name !== 'console') {
      sendJson(ctx.res, 404, { ok: false, error: 'Not available.' });
      return;
    }
    const authResult = auth(ctx, { scope: 'otp:send' });
    if (!authResult) return;
    const challenge = [...core.db.data.challenges].reverse().find((c) => c.appId === authResult.app.id);
    sendJson(ctx.res, 200, { ok: true, challengeId: challenge?.id || null, note: 'Codes are never stored; use the devCode from the send response.' });
  });
}
