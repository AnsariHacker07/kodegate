import http from 'node:http';
import { config as defaultConfig, loadMasterKey, validateConfig } from './config.js';
import { openDb } from './core/db.js';
import { openAudit } from './core/audit.js';
import { createSettings } from './core/settings.js';
import { createAdmin } from './core/admin.js';
import { createSessions } from './core/sessions.js';
import { createApps } from './core/apps.js';
import { createUsage } from './core/usage.js';
import { createOtpService } from './core/otp.js';
import { createLimiter, createLockout } from './core/rate-limit.js';
import { createWebhooks } from './core/webhooks.js';
import { createConsoleProvider } from './providers/console.js';
import { createWebhookProvider } from './providers/webhook.js';
import { createCloudProvider } from './providers/cloud.js';
import { createBaileysProvider } from './providers/baileys.js';
import { createGuard } from './routes/guard.js';
import { registerApiRoutes } from './routes/api.js';
import { registerPageRoutes } from './routes/pages.js';
import { createRouter, readBody, parseCookies, clientIp, applySecurityHeaders, sendJson, sendText, nonce as makeNonce } from './lib/http.js';
import { otpauthUri } from './lib/crypto.js';

/** Builds every collaborator the HTTP layer needs. Tests call this with overrides. */
export async function buildCore({ config = defaultConfig, masterKey, provider: providerOverride, log = console } = {}) {
  const key = masterKey || loadMasterKey();
  validateConfig(key);

  const db = openDb(config.dataDir);
  const audit = openAudit(config.dataDir);
  const settings = createSettings({ db, config, masterKey: key });
  const admin = createAdmin({ db, masterKey: key, config });
  const bootstrap = admin.bootstrap();
  const sessions = createSessions({ db, masterKey: key, config });
  const apps = createApps({ db, masterKey: key, config });
  const usage = createUsage({ db });
  const limiter = createLimiter();
  const lockout = createLockout();
  const webhooks = createWebhooks({ log });

  // Sender alerts reuse the signed webhook machinery with the settings-level target.
  const alert = (event, data) => {
    const target = settings.alertTarget();
    if (!target.url) return;
    webhooks.deliver({ url: target.url, secret: target.secret, event, payload: data, idempotencyKey: `${event}:${data.senderId}:${Date.now()}` }).catch(() => {});
  };

  const providerFactories = {
    console: () => createConsoleProvider({ log }),
    webhook: () => createWebhookProvider({ url: config.provider.webhookUrl, secret: config.provider.webhookSecret }),
    cloud: () =>
      createCloudProvider({
        apiVersion: config.provider.apiVersion,
        phoneNumberId: config.provider.phoneNumberId,
        accessToken: config.provider.accessToken,
        templateName: config.provider.templateName,
        templateLang: config.provider.templateLang,
      }),
    baileys: () => createBaileysProvider({ config, db, settings, log, alert }),
  };

  // The provider can be swapped from the dashboard, so everything talks to this
  // wrapper and the live instance sits behind it.
  let active = providerOverride || null;
  function build(name) {
    const factory = providerFactories[name] || providerFactories[config.provider.name] || providerFactories.console;
    active = factory();
    return active;
  }
  if (!active) build(settings.get().provider || config.provider.name);

  const provider = {
    get name() {
      return active.name;
    },
    get channel() {
      return active.channel;
    },
    ready: (...args) => active.ready(...args),
    status: (...args) => active.status(...args),
    send: (...args) => active.send(...args),
    current: () => active,
    async switchTo(name) {
      if (!providerFactories[name]) throw Object.assign(new Error(`Unknown provider "${name}".`), { status: 400 });
      if (typeof active.stopAll === 'function') {
        try {
          await active.stopAll();
        } catch {
          /* the old provider is going away anyway */
        }
      }
      build(name);
      settings.update({ provider: name });
      if (typeof active.init === 'function') await active.init();
      return provider.status();
    },
  };
  for (const method of ['init', 'listSenders', 'getSender', 'createSender', 'removeSender', 'setPaused', 'requestPairingCode', 'qrFor', 'start', 'stop', 'stopAll']) {
    provider[method] = async (...args) => (typeof active[method] === 'function' ? active[method](...args) : undefined);
  }

  const otp = createOtpService({ db, masterKey: key, config, limiter, lockout, apps, provider, webhooks, audit, usage });
  const guard = createGuard({ sessions, admin, masterKey: key, limiter, lockout, audit, config });

  return {
    config,
    db,
    audit,
    settings,
    admin,
    sessions,
    apps,
    usage,
    limiter,
    lockout,
    provider,
    webhooks,
    otp,
    guard,
    masterKey: key,
    bootstrap,
    totpUri: (secret) => otpauthUri({ secretBase32: secret, account: config.admin.user, issuer: 'KodeGate' }),
  };
}

export function createHttpServer(core, { log = console } = {}) {
  const { config } = core;
  const router = createRouter();
  registerApiRoutes(router, core);
  registerPageRoutes(router, core);

  return http.createServer(async (req, res) => {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendText(res, 400, 'Bad request');
      return;
    }

    const ctx = {
      req,
      res,
      url,
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      params: {},
      body: {},
      cookies: parseCookies(req.headers.cookie),
      ip: clientIp(req, config.trustProxy),
      nonce: makeNonce(),
      core,
    };

    // HEAD answers like GET but never sends the body.
    if (req.method === 'HEAD') res.__head = true;
    applySecurityHeaders(res, { nonce: ctx.nonce, isProduction: config.isProduction });

    try {
      ctx.body = await readBody(req);
    } catch (err) {
      sendJson(res, err.status || 400, { ok: false, error: err.message });
      return;
    }

    const match = router.match(req.method, ctx.path);
    if (!match) {
      if (ctx.path.startsWith('/api/')) sendJson(res, 404, { ok: false, error: 'Unknown endpoint.' });
      else sendText(res, 404, 'Not found');
      return;
    }
    ctx.params = match.params;

    try {
      for (const handler of match.route.handlers) await handler(ctx);
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      if (status >= 500) {
        log.error(`[kodegate] ${req.method} ${ctx.path} failed:`, err);
        try {
          core.audit.record({ actor: 'system', action: 'error', target: ctx.path, detail: err.message, ip: ctx.ip });
        } catch {
          /* best effort */
        }
      }
      if (!res.headersSent) {
        if (ctx.path.startsWith('/api/') || ctx.path.startsWith('/admin/api/')) {
          sendJson(res, status, { ok: false, error: status >= 500 ? 'Internal error.' : err.message });
        } else {
          sendText(res, status, status >= 500 ? 'Something went wrong.' : err.message);
        }
      }
    } finally {
      if (!ctx.path.startsWith('/assets/')) {
        log.info(`${req.method} ${ctx.path} ${res.statusCode} ${Date.now() - started}ms`);
      }
    }
  });
}
