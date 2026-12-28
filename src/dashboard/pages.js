import { h, layout, card, stat, badge, barChart, field, textarea, toggle, selectField, empty, formatWhen } from './layout.js';
import { maskPhone } from '../lib/crypto.js';
import { formatPhone } from '../lib/validate.js';

export function loginPage({ error = '', nonce }) {
  return layout({
    title: 'Sign in',
    nonce,
    body: `<div class="auth-wrap"><div class="card auth-card">
      <div class="auth-head"><div class="brand-mark lg">◈</div><h2>KodeGate</h2><p class="muted small">Self-hosted WhatsApp OTP gateway</p></div>
      <form method="post" action="/login" class="stack">
        <label class="field"><span class="field-label">Username</span><input class="input" name="user" autocomplete="username" required autofocus></label>
        <label class="field"><span class="field-label">Password</span><input class="input" type="password" name="password" autocomplete="current-password" required></label>
        <button class="btn btn-primary btn-block" type="submit">Sign in</button>
      </form>
    </div></div>`,
  });
}

export function totpPage({ error = '', nonce, csrf = '' }) {
  return layout({
    title: 'Two-factor check',
    nonce,
    body: `<div class="auth-wrap"><div class="card auth-card">
      <div class="auth-head"><div class="brand-mark lg">◈</div><h2>One more step</h2><p class="muted small">Enter the 6-digit code from your authenticator app.</p></div>
      <form method="post" action="/login/totp" class="stack">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        <label class="field"><span class="field-label">Authenticator code</span><input class="input mono center" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autofocus></label>
        <label class="field"><span class="field-label">Or a recovery code</span><input class="input mono" name="recovery" placeholder="xxxxx-xxxxx"></label>
        <button class="btn btn-primary btn-block" type="submit">Verify</button>
      </form>
      <p class="muted small center"><a href="/login">Start over</a></p>
    </div></div>`,
  });
}

export function setupNeededPage({ nonce }) {
  return layout({
    title: 'Finish setup',
    nonce,
    body: card({
      title: 'No admin account yet',
      description: 'KodeGate refuses to open the dashboard until an admin exists.',
      body: `<p>Create the first admin from the server console:</p>
      <pre class="code">npm run admin:create</pre>
      <p class="muted small">Or set <code>ADMIN_PASSWORD</code> (12+ characters) in your environment and restart once.</p>`,
    }),
  });
}

function providerTone(status) {
  return status.ready ? 'ok' : 'warn';
}

export function overviewPage({ session, csrf, nonce, apps, usage, audit, provider, settings, admin, flash, error }) {
  const totals = apps.reduce(
    (acc, app) => {
      const t = usage.totals(app.id);
      acc.sent += t.sent;
      acc.verified += t.verified;
      acc.failed += t.failed;
      return acc;
    },
    { sent: 0, verified: 0, failed: 0 }
  );
  // usage.series is the aggregate across every app (wired in the overview route).
  const series = usage.series('__all__', 14);
  const providerStatus = provider.status();

  const appRows = apps.length
    ? `<table class="table table-stack"><thead><tr><th>App</th><th>Slug</th><th>Keys</th><th>Today</th><th></th></tr></thead><tbody>
      ${apps
        .map((app) => {
          const t = usage.current(app.id).day;
          return `<tr>
            <td data-label="App"><a class="strong" href="/apps/${h(app.id)}">${h(app.name)}</a></td>
            <td data-label="Slug"><code>${h(app.slug)}</code></td>
            <td data-label="Keys">${app.keyCount}</td>
            <td data-label="Today">${t.sent} sent · ${t.verified} verified</td>
            <td class="right" data-label=""><a class="btn btn-ghost btn-sm" href="/apps/${h(app.id)}">Open</a></td>
          </tr>`;
        })
        .join('')}
    </tbody></table>`
    : empty({ title: 'No apps yet', hint: 'Create your first app to get an API key.', action: '<a class="btn btn-primary btn-sm" href="/apps">Create an app</a>' });

  const activity = audit.entries.length
    ? `<ul class="feed">${audit.entries
        .slice(0, 8)
        .map(
          (e) => `<li><span class="feed-action">${h(e.action)}</span><span class="feed-target">${h(e.target)}</span><span class="feed-time">${h(formatWhen(e.ts))}</span></li>`
        )
        .join('')}</ul>`
    : empty({ title: 'Nothing logged yet' });

  return layout({
    title: 'Overview',
    subtitle: 'Everything your gateway is doing right now',
    active: 'overview',
    session,
    csrf,
    nonce,
    flash,
    error,
    actions: '<a class="btn btn-primary btn-sm" href="/apps">New app</a>',
    body: `
    <div class="stat-grid">
      ${stat({ label: 'OTPs sent (all time)', value: totals.sent })}
      ${stat({ label: 'Verified (all time)', value: totals.verified, tone: 'ok' })}
      ${stat({ label: 'Failed', value: totals.failed, tone: totals.failed ? 'warn' : '' })}
      ${stat({ label: 'Delivery', value: providerStatus.name, hint: providerStatus.detail })}
    </div>
    <div class="grid-2">
      ${card({ title: 'Last 14 days', description: apps.length > 1 ? `Sends and verifications across all ${apps.length} apps` : 'Sends and verifications', body: barChart(series) })}
      ${card({
        title: 'WhatsApp link',
        body: `<div class="kv"><span>Status</span><span>${badge(providerStatus.ready ? 'online' : 'offline', providerTone(providerStatus))}</span></div>
        <div class="kv"><span>Provider</span><span><code>${h(providerStatus.name)}</code></span></div>
        <div class="kv"><span>Two-factor</span><span>${badge(admin.totpEnabled() ? 'on' : 'off', admin.totpEnabled() ? 'ok' : 'warn')}</span></div>
        <div class="kv"><span>IP allowlist</span><span>${badge(settings.ipAllowlistEnabled ? 'enforcing' : 'off', settings.ipAllowlistEnabled ? 'ok' : 'muted')}</span></div>
        <a class="btn btn-ghost btn-sm mt" href="/whatsapp">Manage WhatsApp</a>`,
      })}
    </div>
    ${card({ title: 'Apps', body: appRows })}
    ${card({ title: 'Recent activity', actions: '<a class="btn btn-ghost btn-sm" href="/audit">View all</a>', body: activity })}
    `,
  });
}

export function appsPage({ session, csrf, nonce, apps, usage, flash, error }) {
  const rows = apps.length
    ? `<table class="table table-stack"><thead><tr><th>App</th><th>Slug</th><th>Keys</th><th>Created</th><th></th></tr></thead><tbody>
    ${apps
      .map(
        (app) => `<tr>
      <td data-label="App"><a class="strong" href="/apps/${h(app.id)}">${h(app.name)}</a></td>
      <td data-label="Slug"><code>${h(app.slug)}</code></td>
      <td data-label="Keys">${app.keyCount}</td>
      <td class="muted" data-label="Created">${h(app.createdAt.slice(0, 10))}</td>
      <td class="right" data-label=""><a class="btn btn-ghost btn-sm" href="/apps/${h(app.id)}">Manage</a></td>
    </tr>`
      )
      .join('')}
    </tbody></table>`
    : empty({ title: 'No apps yet', hint: 'An app is one product that sends OTPs: your site, your CRM, each with its own keys and quota.' });

  return layout({
    title: 'Apps & keys',
    subtitle: 'Each app has its own API keys, template and limits',
    active: 'apps',
    session,
    csrf,
    nonce,
    flash,
    error,
    body: `${card({ title: 'Your apps', body: rows })}
    ${card({
      title: 'New app',
      description: 'You get an API key once, right after creating it',
      body: `<form method="post" action="/apps" class="form-grid">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        ${field({ label: 'Name', name: 'name', placeholder: 'My website', required: true, attrs: 'data-slug-source="create"' })}
        ${field({ label: 'Slug', name: 'slug', placeholder: 'my-website', hint: 'Filled in from the name. Edit it if you want a different one. Lowercase letters, digits, dashes.', attrs: 'data-slug-target="create"' })}
        <div class="form-actions"><button class="btn btn-primary" type="submit">Create app</button></div>
      </form>`,
    })}`,
  });
}

export function appDetailPage({ session, csrf, nonce, app, keys, usage, series, newToken, testResult, flash, error, providerStatus = null }) {
  const cfg = app.config;
  const keyRows = keys.length
    ? `<table class="table"><thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Last used</th><th>State</th><th></th></tr></thead><tbody>
      ${keys
        .map(
          (k) => `<tr>
        <td class="strong">${h(k.name)}</td>
        <td><code>${h(k.prefix)}</code></td>
        <td class="muted small">${k.scopes.map((s) => h(s)).join(', ')}</td>
        <td class="muted small">${k.lastUsedAt ? h(k.lastUsedAt.slice(0, 16).replace('T', ' ')) : 'never'}</td>
        <td>${k.revokedAt ? badge('revoked', 'err') : badge('active', 'ok')}</td>
        <td class="right">${
          k.revokedAt
            ? ''
            : `<div class="row" style="gap:6px;justify-content:flex-end">
                <form method="post" action="/apps/${h(app.id)}/keys/${h(k.id)}/rotate" data-confirm="Rotate this key? A new key is created and the old one stops working immediately.">
                  <input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-ghost btn-sm" type="submit">Rotate</button></form>
                <form method="post" action="/apps/${h(app.id)}/keys/${h(k.id)}/revoke" data-confirm="Revoke this key? Anything using it stops working immediately.">
                  <input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-danger btn-sm" type="submit">Revoke</button></form></div>`
        }</td>
      </tr>`
        )
        .join('')}
    </tbody></table>`
    : empty({ title: 'No keys yet', hint: 'Create one below. The full key is shown once.' });

  const tokenBlock = newToken
    ? `<div class="banner banner-ok"><div><strong>Copy this key now.</strong> It is stored hashed and cannot be shown again.</div><div class="token-row"><code class="token">${h(newToken)}</code><button class="btn btn-ghost btn-sm" data-copy="${h(newToken)}" type="button">Copy</button></div></div>`
    : '';

  return layout({
    title: app.name,
    subtitle: `App · ${app.slug}`,
    active: 'apps',
    session,
    csrf,
    nonce,
    flash,
    error,
    actions: `<a class="btn btn-ghost btn-sm" href="/apps">All apps</a>`,
    body: `
    ${tokenBlock}
    ${
      providerStatus && !providerStatus.ready
        ? `<div class="banner banner-warn"><div><strong>No WhatsApp number is linked yet.</strong> Sending will fail until one is linked. <a href="/whatsapp">Open WhatsApp and scan the QR code</a>.</div></div>`
        : ''
    }
    <div class="stat-grid">
      ${stat({ label: 'Sent today', value: usage.current.day.sent })}
      ${stat({ label: 'Verified today', value: usage.current.day.verified, tone: 'ok' })}
      ${stat({ label: 'Sent this hour', value: usage.current.hour.sent, hint: `quota ${cfg.hourlyQuota}/h` })}
      ${stat({ label: 'Active keys', value: keys.filter((k) => !k.revokedAt).length })}
    </div>
    <div class="grid-2">
      ${card({ title: 'Traffic', description: 'Last 14 days', body: barChart(series) })}
      ${card({
        title: 'Test console',
        description: 'Send and verify a code without leaving the dashboard',
        body: `<div class="stack" id="test-console" data-app="${h(app.id)}" data-csrf="${h(csrf)}">
          <label class="field"><span class="field-label">Phone number</span><input class="input mono" id="test-phone" placeholder="+91 98765 43210"></label>
          <div class="row"><button class="btn btn-primary btn-sm" id="test-send" type="button">Send code</button><span class="muted small" id="test-status"></span></div>
          <div id="test-verify-box" class="hidden">
            <label class="field"><span class="field-label">Code received</span><input class="input mono center" id="test-code" inputmode="numeric" maxlength="8" placeholder="······"></label>
            <button class="btn btn-ghost btn-sm" id="test-verify" type="button">Verify code</button>
          </div>
          <pre class="code small" id="test-output">Waiting for a test…</pre>
        </div>`,
      })}
    </div>
    ${card({
      title: 'API keys',
      description: 'Send with Authorization: Bearer <key> or x-api-key',
      body: `${keyRows}
      <form method="post" action="/apps/${h(app.id)}/keys" class="form-grid mt">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        ${field({ label: 'Key name', name: 'name', placeholder: 'Production', required: true })}
        <div class="field"><span class="field-label">Scopes</span>
          <div class="checks">
            <label class="check"><input type="checkbox" name="scopes" value="otp:send" checked> otp:send</label>
            <label class="check"><input type="checkbox" name="scopes" value="otp:verify" checked> otp:verify</label>
            <label class="check"><input type="checkbox" name="scopes" value="usage:read"> usage:read</label>
          </div>
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">Create key</button></div>
      </form>`,
    })}
    ${card({
      title: 'Behaviour',
      description: 'Per-app OTP rules and message',
      body: `<form method="post" action="/apps/${h(app.id)}" class="form-grid">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        ${field({ label: 'Name', name: 'name', value: app.name, required: true, attrs: 'data-slug-source="edit"' })}
        ${field({ label: 'Slug', name: 'slug', value: app.slug, required: true, attrs: 'data-slug-target="edit"' })}
        ${field({ label: 'OTP length', name: 'otpLength', type: 'number', value: cfg.otpLength, attrs: 'min="4" max="8"' })}
        ${field({ label: 'Expiry (seconds)', name: 'ttlSeconds', type: 'number', value: cfg.ttlSeconds, attrs: 'min="60" max="3600"' })}
        ${field({ label: 'Max attempts', name: 'maxAttempts', type: 'number', value: cfg.maxAttempts, attrs: 'min="1" max="10"' })}
        ${field({ label: 'Resend cooldown (seconds)', name: 'resendCooldownSeconds', type: 'number', value: cfg.resendCooldownSeconds, attrs: 'min="0" max="3600"' })}
        ${field({ label: 'Daily cap per phone', name: 'dailyCapPerPhone', type: 'number', value: cfg.dailyCapPerPhone, attrs: 'min="1" max="100"' })}
        ${field({ label: 'Hourly quota', name: 'hourlyQuota', type: 'number', value: cfg.hourlyQuota, attrs: 'min="1"' })}
        ${field({ label: 'Default country code', name: 'defaultCountryCode', value: cfg.defaultCountryCode, hint: 'Applied to 10-digit numbers without a +' })}
        ${selectField({
          label: 'Code style',
          name: 'otpStyle',
          value: cfg.otpStyle || 'plain',
          hint: 'How {{otp}} appears in the message',
          options: [
            { value: 'plain', label: 'Plain — 482913' },
            { value: 'grouped', label: 'Grouped — 4 8 2  9 1 3' },
            { value: 'spaced', label: 'Spaced — 4 8 2 9 1 3' },
          ],
        })}
        <div class="span-2">${toggle({ label: 'Bold the code', name: 'boldOtp', checked: Boolean(cfg.boldOtp), hint: 'Wraps the code in WhatsApp bold markers' })}</div>
        ${selectField({
          label: 'Send from',
          name: 'sendFrom',
          value: cfg.sendFrom || 'auto',
          hint: 'Which linked number sends this app\'s codes',
          options: [
            { value: 'auto', label: 'Automatic — least recently used number' },
            { value: 'random', label: 'Random — any ready number' },
            ...((providerStatus?.senders || []).map((s) => ({
              value: s.id,
              label: `${s.label}${s.phone ? ' · ' + formatPhone(s.phone) : ' · not linked'}${s.status === 'connected' ? '' : ` (${s.status})`}`,
            }))),
          ],
        })}
        <div class="span-2">
          <div class="row" style="gap:8px;margin-bottom:8px">
            <span class="muted small">Start from a preset:</span>
            <button class="btn btn-ghost btn-sm" type="button" data-template-preset="clean">Clean</button>
            <button class="btn btn-ghost btn-sm" type="button" data-template-preset="minimal">Minimal</button>
            <button class="btn btn-ghost btn-sm" type="button" data-template-preset="security">Security</button>
          </div>
          ${textarea({ label: 'Message template', name: 'template', value: cfg.template, rows: 6, hint: 'Placeholders: {{app}} {{otp}} {{otpSpaced}} {{minutes}}' })}
          <div class="wa-bubble" id="template-preview" data-template="${h(cfg.template)}" data-app="${h(app.name)}"></div>
        </div>
        <div class="span-2 form-actions"><button class="btn btn-primary" type="submit">Save changes</button></div>
      </form>`,
    })}
    ${card({
      title: 'Integrations',
      description: 'Webhook on verification and IP allowlist',
      body: `<form method="post" action="/apps/${h(app.id)}/integrations" class="form-grid">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        <div class="span-2">${toggle({ label: 'Send webhook on verify', name: 'webhookEnabled', checked: cfg.webhook.enabled, hint: 'Signed with the secret below: X-KodeGate-Signature: t=…,v1=…' })}</div>
        ${field({ label: 'Webhook URL', name: 'webhookUrl', value: cfg.webhook.url, placeholder: 'https://example.com/hooks/kodegate' })}
        ${field({ label: 'Webhook secret', name: 'webhookSecret', type: 'password', placeholder: cfg.webhook.hasSecret ? '•••••• saved — leave blank to keep' : 'set a secret', hint: 'Stored encrypted with your master key' })}
        <div class="span-2">${textarea({ label: 'IP allowlist', name: 'ipAllowlist', value: cfg.ipAllowlist.join('\n'), rows: 3, hint: 'One IPv4/IPv6 address or CIDR per line. Empty means any IP with a valid key.' })}</div>
        ${cfg.webhook.insecure ? `<div class="span-2"><div class="banner banner-warn"><div><strong>Plain http:// webhook.</strong> The payload and signature travel unencrypted over the network. Use https:// unless the endpoint is on a trusted private network.</div></div></div>` : ''}
        <div class="span-2 form-actions"><button class="btn btn-primary" type="submit">Save integrations</button></div>
      </form>`,
    })}
    ${card({
      title: 'Danger zone',
      className: 'danger',
      body: `<div class="row between"><div><strong>Delete this app</strong><p class="muted small">Keys are revoked and live challenges are dropped. This cannot be undone.</p></div>
      <form method="post" action="/apps/${h(app.id)}/delete" data-confirm="Delete ${h(app.name)}? Keys are revoked immediately.">
        <input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-danger" type="submit">Delete app</button></form></div>`,
    })}`,
  });
}

export function whatsappPage({ session, csrf, nonce, providerStatus, flash, error }) {
  const isBaileys = providerStatus.name === 'baileys';
  const senders = providerStatus.senders || [];
  const connected = senders.filter((s) => s.status === 'connected');
  const hasLink = senders.length > 0;

  const PROVIDERS = [
    { value: 'baileys', label: 'WhatsApp Web — link a real number by QR' },
    { value: 'console', label: 'Console — testing only, messages are logged, not sent' },
    { value: 'webhook', label: 'Webhook — your own WhatsApp bridge' },
    { value: 'cloud', label: 'Meta Cloud API — official, paid per message' },
  ];
  const providerOptions = PROVIDERS.map(
    (o) => `<option value="${o.value}"${providerStatus.name === o.value ? ' selected' : ''}>${h(o.label)}</option>`
  ).join('');

  const senderCards = senders
    .map((s) => {
      const tone =
        s.status === 'connected' ? 'ok' : s.status === 'qr' || s.status === 'cooldown' ? 'warn' : s.status === 'logged_out' || s.status === 'banned' || s.status === 'error' ? 'err' : 'muted';
      return `<div class="sender" data-sender="${h(s.id)}">
        <div class="sender-head"><div><div class="strong">${h(s.label)}</div><div class="muted small">${s.phone ? h(formatPhone(s.phone)) : 'not linked yet'}</div></div>${badge(s.status, tone)}</div>
        <div class="kv"><span>Sent this hour</span><span>${s.counters?.hourCount ?? 0}</span></div>
        <div class="kv"><span>Sent today</span><span>${s.counters?.dayCount ?? 0}</span></div>
        ${s.cooldownLeftSeconds ? `<div class="kv"><span>Cooling down</span><span>${Math.ceil(s.cooldownLeftSeconds)}s</span></div>` : ''}
        <div class="kv"><span>Hour / day cap</span><span>${s.maxPerHour ?? '—'} / ${s.dailyCap ?? '—'}</span></div>
        ${s.lastError ? `<p class="muted small">${h(s.lastError)}</p>` : ''}
        <form method="post" action="/whatsapp/${h(s.id)}/label" class="row gap wrap" style="margin:8px 0">
          <input type="hidden" name="_csrf" value="${h(csrf)}">
          <input class="input" name="label" value="${h(s.label)}" aria-label="Name this number" style="flex:1;min-width:140px">
          <button class="btn btn-ghost btn-sm" type="submit">Rename</button>
        </form>
        <div class="row gap wrap">
          <form method="post" action="/whatsapp/${h(s.id)}/pause"><input type="hidden" name="_csrf" value="${h(csrf)}"><input type="hidden" name="paused" value="${s.paused ? '0' : '1'}"><button class="btn btn-ghost btn-sm" type="submit">${s.paused ? 'Resume' : 'Pause'}</button></form>
          <form method="post" action="/whatsapp/${h(s.id)}/repair" data-confirm="Repair this number? The saved session is cleared and you pair it again."><input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-ghost btn-sm" type="submit">Repair</button></form>
          <form method="post" action="/whatsapp/${h(s.id)}/remove" data-confirm="Unlink this number? The WhatsApp session is logged out and deleted."><input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-danger btn-sm" type="submit">Unlink</button></form>
        </div>
      </div>`;
    })
    .join('');

  const providerCard = card({
    title: 'Delivery provider',
    description: 'How KodeGate sends your WhatsApp messages',
    body: `<form method="post" action="/whatsapp/provider" class="row gap wrap">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        <select class="input" name="provider" aria-label="Delivery provider" style="flex:1;min-width:200px">${providerOptions}</select>
        <button class="btn btn-primary" type="submit">Use this provider</button>
      </form>
      <div class="kv mt"><span>Active now</span><span><code>${h(providerStatus.name)}</code> — ${h(providerStatus.detail)}</span></div>`,
  });

  const linkLabel = hasLink ? 'Link more WhatsApp' : 'Link WhatsApp';
  const linkButton = `<a class="btn btn-primary" href="/whatsapp/link">${linkLabel}</a>`;

  const poolCard = hasLink
    ? card({
        title: 'Linked numbers',
        description: connected.length ? `${connected.length} of ${senders.length} online` : providerStatus.detail,
        actions: isBaileys ? linkButton : '',
        body: `<div class="senders">${senderCards}</div>`,
      })
    : card({
        title: 'Linked numbers',
        description: 'No number is linked yet',
        body: `<div class="empty">
          <div class="empty-title">No WhatsApp number is linked</div>
          <p class="muted small">OTP sends are refused until one is connected. Link a number to start sending.</p>
          ${isBaileys ? linkButton : `<p class="muted small">Set the provider to <strong>WhatsApp Web</strong> above, then link a number.</p>`}
        </div>`,
      });

  return layout({
    title: 'WhatsApp',
    subtitle: 'Link the numbers that send your codes',
    active: 'whatsapp',
    session,
    csrf,
    nonce,
    flash,
    error,
    actions: isBaileys ? linkButton : '',
    body: `${providerCard}${poolCard}`,
  });
}

/** Its own screen: only the linking UI, never the pool. */
export function whatsappLinkPage({ session, csrf, nonce, providerStatus, target = null, pairing = null, flash, error }) {
  const isBaileys = providerStatus.name === 'baileys';

  if (!isBaileys) {
    return layout({
      title: 'Link WhatsApp',
      subtitle: 'Connect a number to send codes',
      active: 'whatsapp',
      session,
      csrf,
      nonce,
      flash,
      error,
      body: card({
        title: 'Switch to WhatsApp Web first',
        description: `The provider is currently ${providerStatus.name}`,
        body: `<div class="banner banner-warn"><div>Linking a number needs the <strong>WhatsApp Web</strong> provider.</div></div>
          <form method="post" action="/whatsapp/provider">
            <input type="hidden" name="_csrf" value="${h(csrf)}">
            <input type="hidden" name="provider" value="baileys">
            <input type="hidden" name="next" value="/whatsapp/link">
            <button class="btn btn-primary" type="submit">Switch and link a number</button>
          </form>
          <p class="muted small"><a href="/whatsapp">Back to WhatsApp</a></p>`,
      }),
    });
  }

  if (!target) {
    return layout({
      title: 'Link WhatsApp',
      subtitle: 'Connect a number to send codes',
      active: 'whatsapp',
      session,
      csrf,
      nonce,
      flash,
      error,
      body: card({
        title: 'No room for another number',
        description: 'Five numbers are already linked',
        body: `<p class="muted small">Remove one of the linked numbers on the WhatsApp page, then come back here to link a new one.</p>
          <p><a class="btn btn-ghost" href="/whatsapp">Back to WhatsApp</a></p>`,
      }),
    });
  }

  const qrBox = `<div id="qr-box" class="qr-box">${
    target.hasQr
      ? `<img alt="WhatsApp QR code" src="/admin/whatsapp/${h(target.id)}/qr.svg?t=${Date.now()}">`
      : '<div class="qr-placeholder">Waiting for a QR from WhatsApp…</div>'
  }</div>`;

  const codeForm = `<form method="post" action="/whatsapp/${h(target.id)}/pair" class="stack-form">
      <input type="hidden" name="_csrf" value="${h(csrf)}">
      <label class="field"><span class="field-label">Phone number with country code</span>
        <input class="input mono" name="phone" placeholder="9198xxxxxxxx" inputmode="tel" autocomplete="tel" required>
        <span class="field-hint">With or without the country code: 98765 43210, 09876543210 and +91 98765 43210 all work.</span>
      </label>
      <button class="btn btn-primary" type="submit">Get pairing code</button>
    </form>`;

  const codeShown = pairing
    ? `<div class="pair-code" data-expires="${pairing.expiresAt}">
        <div class="pair-code-value">${h(pairing.code)}</div>
        <p class="muted small">Code for <strong>${h(pairing.display || '+' + pairing.phone)}</strong>. Enter it there: WhatsApp → Linked devices → Link with phone number. Expires in <span data-countdown>2:00</span>.</p>
        <div class="row gap wrap">
          <button class="btn btn-ghost btn-sm" type="button" data-copy="${h(pairing.code)}">Copy code</button>
          <form method="post" action="/whatsapp/${h(target.id)}/pair">
            <input type="hidden" name="_csrf" value="${h(csrf)}">
            <input type="hidden" name="phone" value="${h(pairing.phone)}">
            <button class="btn btn-primary btn-sm" type="submit">Get a new code</button>
          </form>
        </div>
      </div>`
    : '';

  return layout({
    title: 'Link WhatsApp',
    subtitle: `Pairing ${target.label} — scan the QR or use a code`,
    active: 'whatsapp',
    session,
    csrf,
    nonce,
    flash,
    error,
    actions: '<a class="btn btn-ghost btn-sm" href="/whatsapp">Back</a>',
    body: card({
      title: 'Scan a QR code',
      description: 'From the phone you want to link',
      body: `${qrBox}
        <ol class="steps mt">
          <li>Open WhatsApp on that phone.</li>
          <li>Settings → Linked devices → Link a device.</li>
          <li>Point the camera at this code.</li>
        </ol>
        <p class="muted small">Refreshes every ~20 seconds. Use a spare number: WhatsApp can ban unofficial clients.</p>`,
    }) +
      card({
        title: 'Or link with a phone number',
        description: 'Use this when the phone you are linking is the one in your hand',
        body: `${codeShown}${codeShown ? '' : codeForm}`,
      }) +
      `<script nonce="${h(nonce)}">window.__KG_WHATSAPP__ = ${JSON.stringify({ provider: providerStatus.name, linkScreen: true, target: target.id, status: target.status }).replaceAll('<', '\\u003c')};</script>`,
  });
}

export function auditPage({ session, csrf, nonce, entries, total, page, chain, flash, error }) {
  const rows = entries.length
    ? `<table class="table"><thead><tr><th>#</th><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th><th>IP</th></tr></thead><tbody>
    ${entries
      .map(
        (e) => `<tr>
      <td class="muted small">${e.seq}</td>
      <td class="muted small">${h(e.ts.slice(0, 19).replace('T', ' '))}</td>
      <td class="small">${h(e.actor)}</td>
      <td><code class="small">${h(e.action)}</code></td>
      <td class="small">${h(e.target)}</td>
      <td class="muted small">${h(e.detail)}</td>
      <td class="muted small">${h(e.ip)}</td>
    </tr>`
      )
      .join('')}
    </tbody></table>`
    : empty({ title: 'Nothing logged yet' });

  const pager = `<div class="row between mt">
    <span class="muted small">${entries.length} of ${total} entries</span>
    <span class="row gap">${page > 0 ? `<a class="btn btn-ghost btn-sm" href="/audit?page=${page - 1}">Newer</a>` : ''}${entries.length === 50 ? `<a class="btn btn-ghost btn-sm" href="/audit?page=${page + 1}">Older</a>` : ''}</span>
  </div>`;

  return layout({
    title: 'Activity',
    subtitle: 'Every send, verify, key change and login, in order',
    active: 'audit',
    session,
    csrf,
    nonce,
    flash,
    error,
    body: `${card({
      title: 'Audit log',
      description: chain.ok ? `Hash chain verified across ${chain.checked} entries` : `Chain broken: ${chain.reason}`,
      actions: badge(chain.ok ? 'chain ok' : 'chain broken', chain.ok ? 'ok' : 'err'),
      body: `${rows}${pager}`,
    })}`,
  });
}

export function settingsPage({ session, csrf, nonce, settings, admin, totp, recoveryCodes, flash, error, baseUrl }) {
  const totpBlock = admin.totpEnabled()
    ? card({
        title: 'Two-factor authentication',
        description: 'Enabled for this account',
        actions: badge('on', 'ok'),
        body: `<form method="post" action="/settings/totp/disable" class="form-grid" data-confirm="Turn off two-factor authentication?">
          <input type="hidden" name="_csrf" value="${h(csrf)}">
          ${field({ label: 'Password', name: 'password', type: 'password', required: true })}
          ${field({ label: 'Current code', name: 'code', placeholder: '123456', attrs: 'inputmode="numeric" maxlength="6"' })}
          <div class="form-actions"><button class="btn btn-danger" type="submit">Turn off 2FA</button></div>
        </form>`,
      })
    : card({
        title: 'Two-factor authentication',
        description: 'Add a second factor to dashboard sign-in',
        actions: badge('off', 'warn'),
        body: totp?.secret
          ? `<div class="stack">
              <p>Add this secret to your authenticator app, then confirm a code to switch it on.</p>
              <div class="token-row"><code class="token">${h(totp.secret)}</code><button class="btn btn-ghost btn-sm" type="button" data-copy="${h(totp.secret)}">Copy</button></div>
              <div class="token-row"><code class="token small">${h(totp.uri)}</code></div>
              <form method="post" action="/settings/totp/confirm" class="row gap">
                <input type="hidden" name="_csrf" value="${h(csrf)}">
                <input class="input mono center" name="code" placeholder="123456" inputmode="numeric" maxlength="6" required>
                <button class="btn btn-primary btn-sm" type="submit">Enable 2FA</button>
              </form>
            </div>`
          : `<form method="post" action="/settings/totp/begin"><input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-primary" type="submit">Set up 2FA</button></form>`,
      });

  const recoveryBlock = recoveryCodes?.length
    ? `<div class="banner banner-warn"><div><strong>Save these recovery codes now.</strong> Each works once if you lose your authenticator.</div>
      <div class="codes">${recoveryCodes.map((c) => `<code>${h(c)}</code>`).join('')}</div></div>`
    : '';

  return layout({
    title: 'Settings',
    subtitle: 'Gateway behaviour and your admin account',
    active: 'settings',
    session,
    csrf,
    nonce,
    flash,
    error,
    body: `${recoveryBlock}
    ${card({
      title: 'Sender alerts',
      description: 'Get a signed webhook when a linked number drops or gets banned',
      body: `<form method="post" action="/settings" class="form-grid">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        <div class="span-2">${field({
          label: 'Alert webhook URL',
          name: 'alertWebhookUrl',
          value: settings.alertWebhookUrl || '',
          placeholder: 'https://example.com/hooks/kodegate-alerts',
          hint: 'Events: sender.disconnected and sender.banned. Must be a public https address - localhost, private IPs and cloud metadata endpoints are refused.',
        })}</div>
        ${field({ label: 'Signing secret', name: 'alertWebhookSecret', type: 'password', placeholder: settings.alertWebhookSecretEnc ? '•••••• saved - leave blank to keep' : 'set a secret', hint: 'Same signature header as app webhooks' })}
        <div class="span-2 form-actions"><button class="btn btn-primary" type="submit">Save settings</button></div>
      </form>`,
    })}
    ${card({
      title: 'Gateway',
      description: 'Applies to every app unless an app overrides it',
      body: `<form method="post" action="/settings" class="form-grid">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        <div class="span-2">${toggle({ label: 'Enforce IP allowlist', name: 'ipAllowlistEnabled', checked: settings.ipAllowlistEnabled, hint: 'Blocks every API call from IPs outside the list below' })}</div>
        <div class="span-2">${textarea({ label: 'Allowed IPs / CIDRs', name: 'ipAllowlist', value: settings.ipAllowlist.join('\n'), rows: 3 })}</div>
        <div class="span-2">${toggle({ label: 'Vary message wording', name: 'spintaxEnabled', checked: settings.spintaxEnabled, hint: 'Rotates a few stock phrases so identical OTP messages are not byte-for-byte identical' })}</div>
        ${field({ label: 'Resend cooldown (s)', name: 'recipientCooldownSeconds', type: 'number', value: settings.recipientCooldownSeconds, attrs: 'min="0"' })}
        ${field({ label: 'Min delay between sends (ms)', name: 'minDelayMs', type: 'number', value: settings.minDelayMs, attrs: 'min="0"' })}
        ${field({ label: 'Max delay between sends (ms)', name: 'maxDelayMs', type: 'number', value: settings.maxDelayMs, attrs: 'min="0"' })}
        ${field({ label: 'Sends per number per hour', name: 'maxPerHour', type: 'number', value: settings.maxPerHour, attrs: 'min="1"' })}
        ${field({ label: 'Sends per number per day', name: 'dailyCap', type: 'number', value: settings.dailyCap, attrs: 'min="1"' })}
        <div class="form-actions"><button class="btn btn-primary" type="submit">Save settings</button></div>
      </form>`,
    })}
    ${totpBlock}
    ${card({
      title: 'Password',
      description: 'Hashed with scrypt; changing it keeps your current session',
      body: `<form method="post" action="/settings/password" class="form-grid">
        <input type="hidden" name="_csrf" value="${h(csrf)}">
        ${field({ label: 'Current password', name: 'current', type: 'password', required: true })}
        ${field({ label: 'New password', name: 'next', type: 'password', required: true, hint: '12 characters minimum' })}
        <div class="form-actions"><button class="btn btn-primary" type="submit">Change password</button></div>
      </form>`,
    })}
    ${card({ title: 'Server', body: `<div class="kv"><span>Public base URL</span><span><code>${h(baseUrl)}</code></span></div><div class="kv"><span>Audit file</span><span><code>data/audit.log</code></span></div>` })}`,
  });
}

const DOC_LANGS = [
  { id: 'curl', label: 'cURL' },
  { id: 'js', label: 'JavaScript' },
  { id: 'node', label: 'Node.js' },
  { id: 'python', label: 'Python' },
];

/** Language switcher with one copyable snippet per language. */
function snippetBox(snippets) {
  const tabs = DOC_LANGS.map(
    (l) => `<button class="tab" type="button" data-lang-tab="${l.id}" aria-pressed="false">${l.label}</button>`
  ).join('');
  const blocks = DOC_LANGS.map(
    (l) => `<div class="code-block" data-lang="${l.id}">
      <button class="btn btn-ghost btn-sm copy-btn" type="button" data-copy="${h(snippets[l.id] || '')}">Copy</button>
      <pre class="code">${h(snippets[l.id] || '')}</pre>
    </div>`
  ).join('');
  return `<div class="lang-switch" role="group" aria-label="Language">${tabs}</div>${blocks}`;
}

export function docsPage({ session, csrf, nonce, baseUrl, apps, flash, error }) {
  const sampleSlug = apps[0]?.slug || 'my-website';
  const sendPath = `${baseUrl}/api/v1/otp/send`;
  const verifyPath = `${baseUrl}/api/v1/otp/verify`;
  const receiptPath = `${baseUrl}/api/v1/otp/receipts/verify`;
  const usagePath = `${baseUrl}/api/v1/usage`;
  const KEY = 'kg_xxx_yyy';

  const sendSnippets = {
    curl: `curl -X POST ${sendPath} \\
  -H "Authorization: Bearer ${KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"+919876543210"}'`,
    js: `const res = await fetch('${sendPath}', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer ${KEY}',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ phone: '+919876543210' }),
});
const data = await res.json();
// { ok, challengeId, channel, expiresIn, attemptsAllowed }`,
    node: `const res = await fetch(process.env.KODEGATE_URL + '/api/v1/otp/send', {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.KODEGATE_KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ phone: '+919876543210' }),
});
const data = await res.json();`,
    python: `import os, requests

res = requests.post(
    "${sendPath}",
    headers={"Authorization": f"Bearer {os.environ['KODEGATE_KEY']}"},
    json={"phone": "+919876543210"},
    timeout=10,
)
data = res.json()
print(data["challengeId"])`,
  };

  const verifySnippets = {
    curl: `curl -X POST ${verifyPath} \\
  -H "Authorization: Bearer ${KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{"challengeId":"challenge-id-from-send","otp":"123456"}'`,
    js: `const res = await fetch('${verifyPath}', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer ${KEY}',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ challengeId, otp }),
});
const data = await res.json();
// { verified: true, receipt }`,
    node: `const res = await fetch(process.env.KODEGATE_URL + '/api/v1/otp/verify', {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.KODEGATE_KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ challengeId, otp }),
});`,
    python: `res = requests.post(
    "${verifyPath}",
    headers={"Authorization": f"Bearer {os.environ['KODEGATE_KEY']}"},
    json={"challengeId": challenge_id, "otp": "123456"},
    timeout=10,
)
assert res.json()["verified"]`,
  };

  const receiptSnippets = {
    curl: `curl -X POST ${receiptPath} \\
  -H "Authorization: Bearer ${KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{"receipt":"kgr1.…"}'`,
    js: `const res = await fetch('${receiptPath}', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer ${KEY}',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ receipt }),
});`,
    node: `const res = await fetch(process.env.KODEGATE_URL + '/api/v1/otp/receipts/verify', {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.KODEGATE_KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ receipt }),
});`,
    python: `res = requests.post(
    "${receiptPath}",
    headers={"Authorization": f"Bearer {os.environ['KODEGATE_KEY']}"},
    json={"receipt": receipt},
    timeout=10,
)`,
  };

  const usageSnippets = {
    curl: `curl ${usagePath} -H "Authorization: Bearer ${KEY}"`,
    js: `const res = await fetch('${usagePath}', {
  headers: { Authorization: 'Bearer ${KEY}' },
});
const usage = await res.json();`,
    node: `const res = await fetch(process.env.KODEGATE_URL + '/api/v1/usage', {
  headers: { Authorization: \`Bearer \${process.env.KODEGATE_KEY}\` },
});`,
    python: `res = requests.get(
    "${usagePath}",
    headers={"Authorization": f"Bearer {os.environ['KODEGATE_KEY']}"},
    timeout=10,
)
print(res.json()["series"])`,
  };

  return layout({
    title: 'API docs',
    subtitle: 'Everything an integration needs',
    active: 'docs',
    session,
    csrf,
    nonce,
    flash,
    error,
    actions: `<a class="btn btn-ghost btn-sm" href="/openapi.yaml">OpenAPI spec</a>`,
    body: `
    ${card({
      title: 'Send an OTP',
      description: 'POST /api/v1/otp/send',
      body: `${snippetBox(sendSnippets)}
      <p class="muted small">Response: <code>{ ok, challengeId, channel, expiresIn, attemptsAllowed }</code>. The code is never returned by the API and never written to a log.</p>
      <p class="muted small">The slug-scoped form <code>POST /api/v1/apps/${h(sampleSlug)}/send-otp</code> works the same way and rejects keys from other apps.</p>`,
    })}
    ${card({
      title: 'Verify an OTP',
      description: 'POST /api/v1/otp/verify',
      body: `${snippetBox(verifySnippets)}
      <p class="muted small">Success returns <code>{ verified: true, receipt }</code>. The receipt is HMAC-signed and valid for 24 hours, so your backend can prove the check later without trusting a bare <code>ok</code>.</p>
      <h3>Check a receipt later</h3>
      ${snippetBox(receiptSnippets)}`,
    })}
    ${card({
      title: 'Usage',
      description: 'GET /api/v1/usage',
      body: `<p class="muted small">Requires a key with the <code>usage:read</code> scope. Returns today's counters, totals and a 14-day series for the app.</p>
      ${snippetBox(usageSnippets)}`,
    })}
    ${card({
      title: 'Status codes',
      body: `<table class="table"><tbody>
        <tr><td><code>200</code></td><td>OK</td></tr>
        <tr><td><code>400</code></td><td>Bad input, wrong code, or invalid phone</td></tr>
        <tr><td><code>401</code></td><td>Missing, unknown or revoked API key</td></tr>
        <tr><td><code>403</code></td><td>Wrong app for the key, missing scope, or blocked IP</td></tr>
        <tr><td><code>404</code></td><td>Unknown or already-used challenge</td></tr>
        <tr><td><code>409</code></td><td>That code was already used</td></tr>
        <tr><td><code>410</code></td><td>Code expired</td></tr>
        <tr><td><code>429</code></td><td>Cooldown, quota, attempt cap or rate limit — check <code>Retry-After</code></td></tr>
        <tr><td><code>503</code></td><td>No WhatsApp number is linked yet (<code>no_sender</code>), or the number this app sends from is paused, cooling down or missing (<code>sender_unavailable</code>, <code>sender_missing</code>)</td></tr>
      </tbody></table>`,
    })}`,
  });
}
