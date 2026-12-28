import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ASSETS_DIR = fileURLToPath(new URL('./assets/', import.meta.url));

/** Asset stamp so a browser picks up new CSS/JS right after a pull. */
function assetVersion() {
  try {
    const stamp = Math.max(fs.statSync(`${ASSETS_DIR}app.js`).mtimeMs, fs.statSync(`${ASSETS_DIR}app.css`).mtimeMs);
    return String(Math.round(stamp)).slice(0, 13);
  } catch {
    return '1';
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "26 Dec, 21:13" in UTC, so today and yesterday are tellable apart at a glance. */
export function formatWhen(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const day = d.getUTCDate();
  const month = MONTHS[d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month}, ${hh}:${mm}`;
}

export function h(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  box: '<path d="M21 8.5 12 3 3 8.5v7L12 21l9-5.5v-7Z"/><path d="M3 8.5 12 14l9-5.5M12 14v7"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.9 9.9 0 0 1-3.2-.5L3 21l1.6-4.4A8.4 8.4 0 0 1 3 11.5 8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5Z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z"/><path d="M20 18v3H6.5A2.5 2.5 0 0 1 4 18.5"/>',
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

const NAV = [
  { href: '/', label: 'Overview', icon: 'grid', key: 'overview' },
  { href: '/apps', label: 'Apps & keys', icon: 'box', key: 'apps' },
  { href: '/whatsapp', label: 'WhatsApp', icon: 'chat', key: 'whatsapp' },
  { href: '/audit', label: 'Activity', icon: 'list', key: 'audit' },
  { href: '/settings', label: 'Settings', icon: 'gear', key: 'settings' },
  { href: '/docs', label: 'API docs', icon: 'book', key: 'docs' },
];

export function layout({ title, body, active = '', session = null, csrf = '', flash = '', error = '', nonce: cspNonce = '', subtitle = '', actions = '' }) {
  const nav = NAV.map(
    (item) =>
      `<a class="nav-item${active === item.key ? ' is-active' : ''}" href="${item.href}">${icon(item.icon)}<span>${item.label}</span></a>`
  ).join('');

  const flashBlock = flash ? `<div class="banner banner-ok" role="status">${h(flash)}</div>` : '';
  const errorBlock = error ? `<div class="banner banner-err" role="alert">${h(error)}</div>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${h(title)} · KodeGate</title>
<script nonce="${cspNonce}">try{var t=localStorage.getItem('kgTheme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>
<link rel="stylesheet" href="/assets/app.css?v=${assetVersion()}">
<link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
</head>
<body>
<div class="shell">
  <div class="nav-backdrop" data-nav-close hidden></div>
  <aside class="sidebar" id="sidebar">
    <a class="brand" href="/">
      <span class="brand-mark">${icon('chat')}</span>
      <span class="brand-text">Kode<span>Gate</span></span>
    </a>
    <nav class="nav">${nav}</nav>
    <div class="sidebar-foot">
      <div class="muted small">v1.0.0</div>
      ${
        session
          ? `<form method="post" action="/logout"><input type="hidden" name="_csrf" value="${h(csrf)}"><button class="btn btn-ghost btn-block" type="submit">Sign out</button></form>`
          : ''
      }
    </div>
  </aside>
  <main class="main">
    <header class="topbar">
      <button class="nav-toggle" type="button" aria-label="Open menu" aria-controls="sidebar" aria-expanded="false" data-nav-toggle>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      </button>
      <div class="topbar-title">
        <h1>${h(title)}</h1>
        ${subtitle ? `<p class="subtitle">${h(subtitle)}</p>` : ''}
      </div>
      <div class="topbar-actions">
        ${actions}
        <button class="theme-toggle" type="button" data-theme-toggle aria-label="Switch theme">◐</button>
      </div>
    </header>
    ${flashBlock}${errorBlock}
    ${body}
  </main>
</div>
<script src="/assets/app.js?v=${assetVersion()}" defer></script>
</body>
</html>`;
}

export function card({ title = '', description = '', body = '', actions = '', className = '' }) {
  return `<section class="card ${className}">
  ${title ? `<div class="card-head"><div><h2>${h(title)}</h2>${description ? `<p class="muted small">${h(description)}</p>` : ''}</div><div class="card-actions">${actions}</div></div>` : ''}
  <div class="card-body">${body}</div>
</section>`;
}

export function stat({ label, value, hint = '', tone = '' }) {
  return `<div class="stat ${tone}"><div class="stat-label">${h(label)}</div><div class="stat-value">${h(value)}</div>${hint ? `<div class="stat-hint">${hint}</div>` : ''}</div>`;
}

export function badge(text, tone = 'muted') {
  return `<span class="badge badge-${tone}">${h(text)}</span>`;
}

export function barChart(series) {
  const width = 640;
  const height = 140;
  const pad = 8;
  const max = Math.max(1, ...series.map((d) => Math.max(d.sent, d.verified)));
  const barWidth = (width - pad * 2) / series.length;
  const bars = series
    .map((d, i) => {
      const x = pad + i * barWidth;
      const sentH = Math.round((d.sent / max) * (height - 34));
      const verH = Math.round((d.verified / max) * (height - 34));
      return `<g>
        <rect x="${x + barWidth * 0.14}" y="${height - 22 - sentH}" width="${barWidth * 0.32}" height="${sentH}" rx="2" fill="#22c55e" opacity="0.85"/>
        <rect x="${x + barWidth * 0.52}" y="${height - 22 - verH}" width="${barWidth * 0.32}" height="${verH}" rx="2" fill="#38bdf8" opacity="0.8"/>
        <title>${d.date}: ${d.sent} sent, ${d.verified} verified</title>
      </g>`;
    })
    .join('');
  const labels = series
    .map((d, i) => {
      if (i % 2 !== 0) return '';
      const x = pad + i * barWidth + barWidth / 2;
      return `<text x="${x}" y="${height - 6}" fill="#6b7787" font-size="9" text-anchor="middle">${d.date.slice(5)}</text>`;
    })
    .join('');
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="OTP sent and verified per day">
    <line x1="${pad}" y1="${height - 22}" x2="${width - pad}" y2="${height - 22}" stroke="#1f2733"/>
    ${bars}${labels}
  </svg>
  <div class="legend"><span class="dot dot-sent"></span> sent <span class="dot dot-verified"></span> verified</div>`;
}

export function field({ label, name, value = '', type = 'text', hint = '', placeholder = '', required = false, attrs = '' }) {
  return `<label class="field">
    <span class="field-label">${h(label)}</span>
    <input class="input" type="${h(type)}" name="${h(name)}" value="${h(value)}" placeholder="${h(placeholder)}" ${required ? 'required' : ''} ${attrs}>
    ${hint ? `<span class="field-hint">${h(hint)}</span>` : ''}
  </label>`;
}

export function textarea({ label, name, value = '', rows = 5, hint = '' }) {
  return `<label class="field">
    <span class="field-label">${h(label)}</span>
    <textarea class="input mono" name="${h(name)}" rows="${rows}">${h(value)}</textarea>
    ${hint ? `<span class="field-hint">${h(hint)}</span>` : ''}
  </label>`;
}

export function selectField({ label, name, value = '', options = [], hint = '' }) {
  const opts = options
    .map((o) => `<option value="${h(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''}>${h(o.label)}</option>`)
    .join('');
  return `<label class="field">
    <span class="field-label">${h(label)}</span>
    <select class="input" name="${h(name)}">${opts}</select>
    ${hint ? `<span class="field-hint">${h(hint)}</span>` : ''}
  </label>`;
}

export function toggle({ label, name, checked = false, hint = '' }) {
  return `<label class="switch-row">
    <input type="checkbox" name="${h(name)}" value="1" ${checked ? 'checked' : ''}>
    <span><span class="field-label">${h(label)}</span>${hint ? `<span class="field-hint">${h(hint)}</span>` : ''}</span>
  </label>`;
}

export function empty({ title, hint = '', action = '' }) {
  return `<div class="empty"><div class="empty-title">${h(title)}</div>${hint ? `<p class="muted small">${h(hint)}</p>` : ''}${action}</div>`;
}
