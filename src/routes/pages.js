import fs from 'node:fs';
import { redirect, sendHtml, sendText, sendJson, serveStatic } from '../lib/http.js';
import { ValidationError, normalizePhone, formatPhone } from '../lib/validate.js';
import {
  loginPage,
  totpPage,
  setupNeededPage,
  overviewPage,
  appsPage,
  appDetailPage,
  whatsappPage,
  whatsappLinkPage,
  auditPage,
  settingsPage,
  docsPage,
} from '../dashboard/pages.js';

function flashFrom(query) {
  return { flash: query.ok ? String(query.ok).slice(0, 200) : '', error: query.err ? String(query.err).slice(0, 300) : '' };
}

function flashTo(res, path, { ok, err } = {}) {
  const params = new URLSearchParams();
  if (ok) params.set('ok', ok);
  if (err) params.set('err', err);
  const suffix = params.toString();
  redirect(res, suffix ? `${path}?${suffix}` : path);
}

export function registerPageRoutes(router, core) {
  const { config, guard, sessions, admin, apps, usage, audit, settings, provider, otp, db } = core;
  const assetsDir = new URL('../dashboard/assets/', import.meta.url).pathname;
  const pairingCodes = new Map(); // senderId -> { code, phone, expiresAt }
  // Numbers that must never be linked here, from BLOCKED_PAIRING_NUMBERS (comma separated, digits only).
  // Empty by default so no real number is stored in the repository.
  const BLOCKED_PAIRING = String(config.blockedPairingNumbers || '')
    .split(',')
    .map((n) => n.replace(/\D/g, ''))
    .filter(Boolean);

  function livePairing(senderId) {
    const entry = pairingCodes.get(senderId);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      pairingCodes.delete(senderId);
      return null;
    }
    return entry;
  }

  function baseUrl(ctx) {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    const proto = config.isProduction ? 'https' : 'http';
    return `${proto}://${ctx.req.headers.host || `localhost:${config.port}`}`;
  }

  function aggregateSeries(appList, usage, days = 14) {
    const totals = new Map();
    for (const app of appList) {
      for (const point of usage.series(app.id, days)) {
        const row = totals.get(point.date) || { date: point.date, sent: 0, verified: 0, failed: 0 };
        row.sent += point.sent;
        row.verified += point.verified;
        row.failed += point.failed;
        totals.set(point.date, row);
      }
    }
    return [...totals.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  function page(ctx, { full = true } = {}) {
    const session = guard.requirePage(ctx, { full });
    return session;
  }

  // ── Auth ───────────────────────────────────────────────────────────────────
  router.get('/login', (ctx) => {
    if (!admin.get()) {
      sendHtml(ctx.res, 200, setupNeededPage({ nonce: ctx.nonce }));
      return;
    }
    sendHtml(ctx.res, 200, loginPage({ error: flashFrom(ctx.query).error, nonce: ctx.nonce }));
  });

  router.post('/login', (ctx) => {
    const result = guard.login({
      user: ctx.body.user,
      password: ctx.body.password,
      ip: ctx.ip,
      userAgent: ctx.req.headers['user-agent'] || '',
    });
    if (!result.ok) {
      const messages = {
        bad_credentials: 'Wrong username or password.',
        rate_limited: 'Too many attempts from this address. Try again later.',
        locked: 'Too many failed attempts. Wait a few minutes.',
        no_admin: 'No admin account exists yet. Run npm run admin:create.',
      };
      sendHtml(ctx.res, result.reason === 'rate_limited' ? 429 : 401, loginPage({ error: messages[result.reason] || 'Sign-in failed.', nonce: ctx.nonce }));
      return;
    }
    ctx.res.setHeader('Set-Cookie', sessions.cookie(result.token, config.session.ttlMinutes * 60));
    redirect(ctx.res, result.needTotp ? '/login/totp' : '/');
  });

  router.get('/login/totp', (ctx) => {
    const session = guard.requirePage(ctx, { full: false });
    if (!session) return;
    if (session.stage === 'full') {
      redirect(ctx.res, '/');
      return;
    }
    sendHtml(ctx.res, 200, totpPage({ error: flashFrom(ctx.query).error, nonce: ctx.nonce, csrf: guard.csrfFor(session) }));
  });

  router.post('/login/totp', (ctx) => {
    const session = guard.requirePage(ctx, { full: false });
    if (!session) return;
    if (!guard.checkCsrf(ctx)) {
      sendHtml(ctx.res, 403, totpPage({ error: 'Reload the page and try again.', nonce: ctx.nonce, csrf: ctx.csrf }));
      return;
    }
    const recovery = String(ctx.body.recovery || '').trim();
    if (recovery) {
      if (!admin.consumeRecoveryCode(recovery)) {
        audit.record({ actor: 'admin', action: 'admin.recovery_failed', target: 'login', detail: 'invalid code', ip: ctx.ip });
        sendHtml(ctx.res, 401, totpPage({ error: 'That recovery code is not valid.', nonce: ctx.nonce, csrf: ctx.csrf }));
        return;
      }
      sessions.promote(session, 'full');
      audit.record({ actor: 'admin', action: 'admin.login', target: 'dashboard', detail: 'recovery code', ip: ctx.ip });
      redirect(ctx.res, '/');
      return;
    }
    const result = guard.completeTotp({ session, code: ctx.body.code, ip: ctx.ip });
    if (!result.ok) {
      sendHtml(ctx.res, 401, totpPage({ error: 'That code did not match. Try the next one.', nonce: ctx.nonce, csrf: ctx.csrf }));
      return;
    }
    redirect(ctx.res, '/');
  });

  router.post('/logout', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) {
      guard.rejectCsrf(ctx);
      return;
    }
    sessions.revoke(ctx.cookies[sessions.COOKIE_NAME]);
    ctx.res.setHeader('Set-Cookie', sessions.clearedCookie());
    redirect(ctx.res, '/login');
  });

  // ── Overview ───────────────────────────────────────────────────────────────
  router.get('/', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    sendHtml(
      ctx.res,
      200,
      overviewPage({
        session,
        csrf: ctx.csrf,
        nonce: ctx.nonce,
        apps: apps.list().map((app) => apps.publicApp(app)),
        usage: { ...usage, series: (appId, days) => aggregateSeries(apps.list(), usage, days) },
        audit: audit.read({ limit: 8 }),
        provider,
        settings: settings.get(),
        admin,
        ...flashFrom(ctx.query),
      })
    );
  });

  // ── Apps ───────────────────────────────────────────────────────────────────
  router.get('/apps', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    sendHtml(
      ctx.res,
      200,
      appsPage({ session, csrf: ctx.csrf, nonce: ctx.nonce, apps: apps.list().map((app) => apps.publicApp(app)), usage, ...flashFrom(ctx.query) })
    );
  });

  router.post('/apps', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    try {
      const app = apps.create({ name: ctx.body.name, slug: ctx.body.slug });
      const { token } = apps.createKey(app.id, { name: 'Default key', scopes: ['otp:send', 'otp:verify'] });
      audit.record({ actor: 'admin', action: 'app.created', target: app.slug, detail: app.name, ip: ctx.ip });
      audit.record({ actor: 'admin', action: 'key.created', target: app.slug, detail: 'default key', ip: ctx.ip });
      renderApp(ctx, session, app, { newToken: token, flash: 'App created. Copy the key below.' });
    } catch (err) {
      sendHtml(ctx.res, err.status || 400, appsPage({ session, csrf: ctx.csrf, nonce: ctx.nonce, apps: apps.list().map((a) => apps.publicApp(a)), usage, error: err.message }));
    }
  });

  function renderApp(ctx, session, app, extra = {}) {
    sendHtml(
      ctx.res,
      extra.status || 200,
      appDetailPage({
        session,
        csrf: ctx.csrf,
        nonce: ctx.nonce,
        app,
        keys: apps.listKeys(app.id),
        usage: { current: usage.current(app.id) },
        providerStatus: provider.status(),
        series: usage.series(app.id, 14),
        newToken: extra.newToken || '',
        flash: extra.flash || '',
        error: extra.error || '',
      })
    );
  }

  router.get('/apps/:id', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    const app = apps.get(ctx.params.id);
    if (!app) {
      flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
      return;
    }
    renderApp(ctx, session, app, { ...flashFrom(ctx.query), newToken: ctx.query.key || '' });
  });

  router.post('/apps/:id', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const app = apps.get(ctx.params.id);
    if (!app) return flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
    try {
      apps.update(app.id, {
        name: ctx.body.name,
        slug: ctx.body.slug,
        otpLength: ctx.body.otpLength,
        ttlSeconds: ctx.body.ttlSeconds,
        maxAttempts: ctx.body.maxAttempts,
        resendCooldownSeconds: ctx.body.resendCooldownSeconds,
        dailyCapPerPhone: ctx.body.dailyCapPerPhone,
        hourlyQuota: ctx.body.hourlyQuota,
        defaultCountryCode: ctx.body.defaultCountryCode,
        template: ctx.body.template,
        otpStyle: ctx.body.otpStyle,
        boldOtp: ctx.body.boldOtp === '1',
        sendFrom: ctx.body.sendFrom,
      });
      audit.record({ actor: 'admin', action: 'app.updated', target: app.slug, detail: 'settings saved', ip: ctx.ip });
      flashTo(ctx.res, `/apps/${app.id}`, { ok: 'Changes saved.' });
    } catch (err) {
      flashTo(ctx.res, `/apps/${app.id}`, { err: err.message });
    }
  });

  router.post('/apps/:id/integrations', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const app = apps.get(ctx.params.id);
    if (!app) return flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
    try {
      const patch = {
        webhook: {
          enabled: ctx.body.webhookEnabled === '1',
          url: ctx.body.webhookUrl || '',
          onVerify: true,
          onSend: false,
        },
        ipAllowlist: String(ctx.body.ipAllowlist || ''),
      };
      if (ctx.body.webhookSecret) patch.webhookSecret = String(ctx.body.webhookSecret);
      apps.update(app.id, patch);
      audit.record({ actor: 'admin', action: 'app.integrations', target: app.slug, detail: 'webhook/ip saved', ip: ctx.ip });
      flashTo(ctx.res, `/apps/${app.id}`, { ok: 'Integrations saved.' });
    } catch (err) {
      flashTo(ctx.res, `/apps/${app.id}`, { err: err.message });
    }
  });

  router.post('/apps/:id/keys', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const app = apps.get(ctx.params.id);
    if (!app) return flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
    try {
      const scopes = Array.isArray(ctx.body.scopes) ? ctx.body.scopes : ctx.body.scopes ? [ctx.body.scopes] : [];
      const { token } = apps.createKey(app.id, { name: ctx.body.name, scopes });
      audit.record({ actor: 'admin', action: 'key.created', target: app.slug, detail: `scopes=${scopes.join(',')}`, ip: ctx.ip });
      renderApp(ctx, session, app, { newToken: token, flash: 'Key created. Copy it now.' });
    } catch (err) {
      renderApp(ctx, session, app, { error: err.message });
    }
  });

  // Swap a key in one step: new key shown once, old one revoked immediately.
  router.post('/apps/:id/keys/:keyId/rotate', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const app = apps.get(ctx.params.id);
    if (!app) return flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
    try {
      const old = apps.listKeys(app.id).find((k) => k.id === ctx.params.keyId);
      const { token } = apps.createKey(app.id, { name: `${old?.name || 'Key'} (rotated)`, scopes: old?.scopes || ['otp:send', 'otp:verify'] });
      apps.revokeKey(app.id, ctx.params.keyId);
      audit.record({ actor: 'admin', action: 'key.rotated', target: app.slug, detail: ctx.params.keyId, ip: ctx.ip });
      renderApp(ctx, session, app, { newToken: token, flash: 'Key rotated. The old key stopped working; copy the new one now.' });
    } catch (err) {
      renderApp(ctx, session, app, { error: err.message });
    }
  });

  router.post('/apps/:id/keys/:keyId/revoke', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const app = apps.get(ctx.params.id);
    if (!app) return flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
    try {
      apps.revokeKey(app.id, ctx.params.keyId);
      audit.record({ actor: 'admin', action: 'key.revoked', target: app.slug, detail: ctx.params.keyId, ip: ctx.ip });
      flashTo(ctx.res, `/apps/${app.id}`, { ok: 'Key revoked.' });
    } catch (err) {
      flashTo(ctx.res, `/apps/${app.id}`, { err: err.message });
    }
  });

  router.post('/apps/:id/delete', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const app = apps.get(ctx.params.id);
    if (!app) return flashTo(ctx.res, '/apps', { err: 'That app does not exist.' });
    apps.remove(app.id);
    audit.record({ actor: 'admin', action: 'app.deleted', target: app.slug, detail: app.name, ip: ctx.ip });
    flashTo(ctx.res, '/apps', { ok: 'App deleted.' });
  });

  // ── WhatsApp ───────────────────────────────────────────────────────────────
  router.get('/whatsapp', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    sendHtml(
      ctx.res,
      200,
      whatsappPage({ session, csrf: ctx.csrf, nonce: ctx.nonce, providerStatus: provider.status(), ...flashFrom(ctx.query) })
    );
  });

  // Linking lives on its own screen so the pool page stays a pool page.
  router.get('/whatsapp/link', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    const status = provider.status();
    if (provider.name !== 'baileys') {
      sendHtml(ctx.res, 200, whatsappLinkPage({ session, csrf: ctx.csrf, nonce: ctx.nonce, providerStatus: status, ...flashFrom(ctx.query) }));
      return;
    }
    const senders = status.senders || [];
    let target = senders.find((s) => s.status !== 'connected');
    if (!target) {
      if (senders.length >= 5) {
        sendHtml(ctx.res, 200, whatsappLinkPage({ session, csrf: ctx.csrf, nonce: ctx.nonce, providerStatus: status, ...flashFrom(ctx.query) }));
        return;
      }
      try {
        const created = await provider.createSender({ label: `Number ${senders.length + 1}` });
        target = { id: created.id, label: created.label, status: created.status, hasQr: false };
        audit.record({ actor: 'admin', action: 'whatsapp.link_started', target: created.id, detail: 'waiting for QR', ip: ctx.ip });
      } catch (err) {
        sendHtml(ctx.res, 200, whatsappLinkPage({ session, csrf: ctx.csrf, nonce: ctx.nonce, providerStatus: status, error: err.message, ...flashFrom(ctx.query) }));
        return;
      }
    }
    sendHtml(
      ctx.res,
      200,
      whatsappLinkPage({
        session,
        csrf: ctx.csrf,
        nonce: ctx.nonce,
        providerStatus: provider.status(),
        target,
        pairing: livePairing(target.id),
        ...flashFrom(ctx.query),
      })
    );
  });

  // Switch delivery provider from the dashboard, no restart or env edit.
  router.post('/whatsapp/provider', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const name = String(ctx.body.provider || '').trim();
    try {
      await provider.switchTo(name);
      audit.record({ actor: 'admin', action: 'whatsapp.provider', target: name, detail: 'provider switched', ip: ctx.ip });
      const next = String(ctx.body.next || '');
      const dest = next.startsWith('/whatsapp') ? next : '/whatsapp';
      flashTo(ctx.res, dest, { ok: `Provider switched to ${name}.` });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp', { err: err.message });
    }
  });

  // Link with a phone number + 8-digit code, for when scanning your own QR is impossible.
  router.post('/whatsapp/:id/pair', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    if (provider.name !== 'baileys') return flashTo(ctx.res, '/whatsapp', { err: 'Linking needs the WhatsApp Web provider.' });
    // Accepts "98765 43210", "09876543210" and "+91 98765 43210" alike.
    const digits = normalizePhone(String(ctx.body.phone || ''), config.otp.defaultCountryCode);
    if (!digits) {
      return flashTo(ctx.res, '/whatsapp/link', {
        err: 'That number did not look right. Enter it with the country code, for example 919876543210.',
      });
    }
    if (BLOCKED_PAIRING.some((n) => digits.endsWith(n))) {
      return flashTo(ctx.res, '/whatsapp/link', { err: 'That number cannot be used here. Use the other phone.' });
    }
    try {
      const result = await provider.requestPairingCode(ctx.params.id, digits);
      if (!result?.code) throw new Error('WhatsApp did not return a code. Try again in a few seconds.');
      pairingCodes.set(ctx.params.id, {
        code: result.code,
        phone: digits,
        display: formatPhone(digits, config.otp.defaultCountryCode),
        expiresAt: Date.now() + 120_000,
      });
      audit.record({ actor: 'admin', action: 'whatsapp.pairing_code', target: ctx.params.id, detail: 'code requested', ip: ctx.ip });
      flashTo(ctx.res, '/whatsapp/link', { ok: 'Code ready. Enter it on that phone within two minutes.' });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp/link', { err: err.message });
    }
  });

  router.post('/whatsapp/new', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    if (provider.name !== 'baileys') {
      flashTo(ctx.res, '/whatsapp', { err: 'Linking needs WHATSAPP_PROVIDER=baileys.' });
      return;
    }
    try {
      const sender = await provider.createSender({ label: ctx.body.label });
      audit.record({ actor: 'admin', action: 'whatsapp.linked', target: sender.id, detail: 'waiting for QR scan', ip: ctx.ip });
      flashTo(ctx.res, '/whatsapp', { ok: 'Number added. Scan the QR code with that phone.' });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp', { err: err.message });
    }
  });

  // Repair: forget the saved session and pair the number again.
  router.post('/whatsapp/:id/repair', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    if (provider.name !== 'baileys') return flashTo(ctx.res, '/whatsapp', { err: 'Repair needs the WhatsApp Web provider.' });
    try {
      await provider.repairSender(ctx.params.id);
      audit.record({ actor: 'admin', action: 'whatsapp.repaired', target: ctx.params.id, detail: 'session cleared, pairing restarted', ip: ctx.ip });
      flashTo(ctx.res, '/whatsapp', { ok: 'Session cleared. Pair the number again with the QR or a code.' });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp', { err: err.message });
    }
  });

  router.post('/whatsapp/:id/label', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    try {
      await provider.renameSender(ctx.params.id, ctx.body.label);
      audit.record({ actor: 'admin', action: 'whatsapp.renamed', target: ctx.params.id, detail: 'label updated', ip: ctx.ip });
      flashTo(ctx.res, '/whatsapp', { ok: 'Name updated.' });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp', { err: err.message });
    }
  });

  router.post('/whatsapp/:id/pause', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    try {
      const paused = ctx.body.paused === '1';
      await provider.setPaused(ctx.params.id, paused);
      audit.record({ actor: 'admin', action: paused ? 'whatsapp.paused' : 'whatsapp.resumed', target: ctx.params.id, ip: ctx.ip });
      flashTo(ctx.res, '/whatsapp', { ok: paused ? 'Sender paused.' : 'Sender resumed.' });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp', { err: err.message });
    }
  });

  router.post('/whatsapp/:id/remove', async (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    try {
      await provider.removeSender(ctx.params.id);
      audit.record({ actor: 'admin', action: 'whatsapp.removed', target: ctx.params.id, detail: 'session deleted', ip: ctx.ip });
      flashTo(ctx.res, '/whatsapp', { ok: 'Number unlinked.' });
    } catch (err) {
      flashTo(ctx.res, '/whatsapp', { err: err.message });
    }
  });

  // ── Audit ──────────────────────────────────────────────────────────────────
  router.get('/audit', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    const pageNum = Math.max(0, Number(ctx.query.page || 0) || 0);
    const all = audit.read({ limit: 10_000 });
    const perPage = 50;
    const slice = all.entries.slice(pageNum * perPage, pageNum * perPage + perPage);
    sendHtml(
      ctx.res,
      200,
      auditPage({
        session,
        csrf: ctx.csrf,
        nonce: ctx.nonce,
        entries: slice,
        total: all.total,
        page: pageNum,
        chain: audit.verify(),
        ...flashFrom(ctx.query),
      })
    );
  });

  // ── Settings ───────────────────────────────────────────────────────────────
  function renderSettings(ctx, session, extra = {}) {
    sendHtml(
      ctx.res,
      extra.status || 200,
      settingsPage({
        session,
        csrf: ctx.csrf,
        nonce: ctx.nonce,
        settings: settings.get(),
        admin,
        totp: extra.totp || null,
        recoveryCodes: extra.recoveryCodes || null,
        baseUrl: baseUrl(ctx),
        flash: extra.flash || '',
        error: extra.error || '',
      })
    );
  }

  router.get('/settings', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    renderSettings(ctx, session, flashFrom(ctx.query));
  });

  router.post('/settings', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    try {
      settings.update({
        ipAllowlistEnabled: ctx.body.ipAllowlistEnabled === '1',
        ipAllowlist: String(ctx.body.ipAllowlist || ''),
        spintaxEnabled: ctx.body.spintaxEnabled === '1',
        recipientCooldownSeconds: ctx.body.recipientCooldownSeconds,
        minDelayMs: ctx.body.minDelayMs,
        maxDelayMs: ctx.body.maxDelayMs,
        maxPerHour: ctx.body.maxPerHour,
        dailyCap: ctx.body.dailyCap,
        alertWebhookUrl: ctx.body.alertWebhookUrl,
        ...(ctx.body.alertWebhookSecret ? { alertWebhookSecret: ctx.body.alertWebhookSecret } : {}),
      });
      audit.record({ actor: 'admin', action: 'settings.updated', target: 'gateway', detail: 'global settings', ip: ctx.ip });
      flashTo(ctx.res, '/settings', { ok: 'Settings saved.' });
    } catch (err) {
      flashTo(ctx.res, '/settings', { err: err.message });
    }
  });

  router.post('/settings/password', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const result = admin.changePassword(ctx.body.current, ctx.body.next);
    if (!result.ok) {
      const messages = { bad_password: 'Current password is wrong.', too_short: 'New password must be 12+ characters.', no_admin: 'No admin account.' };
      flashTo(ctx.res, '/settings', { err: messages[result.reason] || 'Could not change the password.' });
      return;
    }
    audit.record({ actor: 'admin', action: 'admin.password_changed', target: 'admin', ip: ctx.ip });
    flashTo(ctx.res, '/settings', { ok: 'Password changed.' });
  });

  router.post('/settings/totp/begin', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const secret = admin.beginTotpEnrollment();
    const uri = core.totpUri(secret);
    audit.record({ actor: 'admin', action: 'admin.totp_begin', target: 'admin', ip: ctx.ip });
    renderSettings(ctx, session, { totp: { secret, uri } });
  });

  router.post('/settings/totp/confirm', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const result = admin.confirmTotpEnrollment(ctx.body.code);
    if (!result.ok) {
      renderSettings(ctx, session, { error: 'That code did not match. Check the clock on your phone and try again.' });
      return;
    }
    audit.record({ actor: 'admin', action: 'admin.totp_enabled', target: 'admin', ip: ctx.ip });
    renderSettings(ctx, session, { flash: 'Two-factor is on.', recoveryCodes: result.recoveryCodes });
  });

  router.post('/settings/totp/disable', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) return guard.rejectCsrf(ctx);
    const result = admin.disableTotp(ctx.body.password, ctx.body.code);
    if (!result.ok) {
      flashTo(ctx.res, '/settings', { err: 'Password or code did not match.' });
      return;
    }
    audit.record({ actor: 'admin', action: 'admin.totp_disabled', target: 'admin', ip: ctx.ip });
    flashTo(ctx.res, '/settings', { ok: 'Two-factor is off.' });
  });

  // ── Docs ───────────────────────────────────────────────────────────────────
  router.get('/docs', (ctx) => {
    const session = page(ctx);
    if (!session) return;
    sendHtml(
      ctx.res,
      200,
      docsPage({
        session,
        csrf: ctx.csrf,
        nonce: ctx.nonce,
        baseUrl: baseUrl(ctx),
        apps: apps.list(),
        ...flashFrom(ctx.query),
      })
    );
  });

  // ── Assets ─────────────────────────────────────────────────────────────────
  router.get('/assets/*', (ctx) => {
    const rest = ctx.params.rest;
    // No caching: a git pull must show up on the next page load, not five minutes later.
    if (!serveStatic(assetsDir.replace(/\/$/, ''), rest, ctx.res, { cacheSeconds: 0 })) {
      sendText(ctx.res, 404, 'Not found');
    }
  });

  // ── Admin JSON endpoints used by the dashboard ─────────────────────────────
  router.get('/admin/api/whatsapp', (ctx) => {
    if (!guard.requireApi(ctx)) return;
    sendJson(ctx.res, 200, provider.status());
  });

  router.get('/admin/whatsapp/:id/qr.svg', async (ctx) => {
    if (!guard.requireApi(ctx)) return;
    const qr = provider.qrFor ? provider.qrFor(ctx.params.id) : null;
    if (!qr) {
      sendText(ctx.res, 404, 'No QR right now');
      return;
    }
    const { qrSvg } = await import('../lib/qr.js');
    const svg = await qrSvg(qr);
    ctx.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    ctx.res.end(svg);
  });

  router.post('/admin/api/apps/:id/test-send', async (ctx) => {
    const session = guard.requireApi(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) {
      sendJson(ctx.res, 403, { ok: false, error: 'Reload the page and try again.', code: 'csrf' });
      return;
    }
    const app = apps.get(ctx.params.id);
    if (!app) {
      sendJson(ctx.res, 404, { ok: false, error: 'App not found.' });
      return;
    }
    const result = await otp.send({ app, key: null, phoneRaw: ctx.body.phone, ip: ctx.ip, source: 'console' });
    sendJson(ctx.res, result.status, result.body);
  });

  router.post('/admin/api/apps/:id/test-verify', (ctx) => {
    const session = guard.requireApi(ctx);
    if (!session) return;
    if (!guard.checkCsrf(ctx)) {
      sendJson(ctx.res, 403, { ok: false, error: 'Reload the page and try again.', code: 'csrf' });
      return;
    }
    const app = apps.get(ctx.params.id);
    if (!app) {
      sendJson(ctx.res, 404, { ok: false, error: 'App not found.' });
      return;
    }
    const result = otp.verify({ app, challengeId: ctx.body.challengeId, code: ctx.body.otp, ip: ctx.ip });
    sendJson(ctx.res, result.status, result.body);
  });

  router.get('/openapi.yaml', (ctx) => {
    const file = new URL('../../openapi.yaml', import.meta.url).pathname;
    try {
      sendText(ctx.res, 200, fs.readFileSync(file, 'utf8'), 'application/yaml; charset=utf-8');
    } catch {
      sendText(ctx.res, 404, 'openapi.yaml is missing from this build');
    }
  });
}
