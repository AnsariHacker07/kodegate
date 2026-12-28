(() => {
  const csrf = () => document.querySelector('meta[name="csrf"]')?.content || '';

  document.addEventListener('click', async (event) => {
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      const value = copy.getAttribute('data-copy');
      try {
        await navigator.clipboard.writeText(value);
        const original = copy.textContent;
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = original; }, 1200);
      } catch {
        copy.textContent = 'Copy failed';
      }
    }
  });

  document.addEventListener('submit', (event) => {
    const form = event.target;
    const message = form.getAttribute('data-confirm');
    if (message && !window.confirm(message)) event.preventDefault();
  });

  // Live template preview on the app page
  const preview = document.getElementById('template-preview');
  if (preview) {
    const area = document.querySelector('textarea[name="template"]');
    const appName = preview.dataset.app || 'App';
    const render = () => {
      const tpl = (area?.value || '').trim();
      preview.textContent = tpl
        .replaceAll('{{app}}', appName)
        .replaceAll('{{otp}}', '482913')
        .replaceAll('{{otpSpaced}}', '4 8 2 9 1 3')
        .replaceAll('{{minutes}}', '5');
    };
    area?.addEventListener('input', render);
    render();
  }

  // Test console
  const console_ = document.getElementById('test-console');
  if (console_) {
    const appId = console_.dataset.app;
    const token = console_.dataset.csrf;
    const status = document.getElementById('test-status');
    const output = document.getElementById('test-output');
    const verifyBox = document.getElementById('test-verify-box');
    let challengeId = null;
    const post = async (url, body) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    document.getElementById('test-send')?.addEventListener('click', async () => {
      const phone = document.getElementById('test-phone').value.trim();
      status.textContent = 'Sending…';
      output.textContent = '';
      const { status: code, data } = await post(`/admin/api/apps/${appId}/test-send`, { phone });
      if (data.ok) {
        challengeId = data.challengeId;
        status.textContent = 'Sent';
        verifyBox.classList.remove('hidden');
        output.textContent = JSON.stringify(data, null, 2);
      } else {
        status.textContent = 'Failed';
        output.textContent = JSON.stringify(data, null, 2);
      }
      if (code >= 400) status.textContent = `Failed (${code})`;
    });
    document.getElementById('test-verify')?.addEventListener('click', async () => {
      const otp = document.getElementById('test-code').value.trim();
      if (!challengeId) {
        output.textContent = 'Send a code first.';
        return;
      }
      const { data } = await post(`/admin/api/apps/${appId}/test-verify`, { challengeId, otp });
      output.textContent = JSON.stringify(data, null, 2);
    });
  }

  // WhatsApp: the pool page refreshes badges; the link screen polls its own
  // pairing target and leaves for the pool once the number is connected.
  const boot = window.__KG_WHATSAPP__;
  if (boot && boot.provider === 'baileys') {
    const qrBox = document.getElementById('qr-box');
    let lastQr = '';
    let timer = null;
    const tick = async () => {
      try {
        const res = await fetch('/admin/api/whatsapp', { headers: { Accept: 'application/json' } });
        if (!res.ok) return;
        const data = await res.json();
        const senders = data.senders || [];

        if (boot.linkScreen) {
          const target = senders.find((s) => s.id === boot.target);
          if (target && target.status === 'connected') {
            if (timer) clearInterval(timer);
            if (sessionStorage.getItem('kgLinkDone') !== boot.target) {
              sessionStorage.setItem('kgLinkDone', boot.target);
              window.location.replace('/whatsapp');
            }
            return;
          }
          if (target && target.hasQr && qrBox) {
            const stamp = String(Date.now());
            if (lastQr !== target.id + stamp.slice(0, -4)) {
              lastQr = target.id + stamp.slice(0, -4);
              qrBox.innerHTML = `<img alt="WhatsApp QR code" src="/admin/whatsapp/${encodeURIComponent(target.id)}/qr.svg?t=${stamp}">`;
            }
          }
          return;
        }

        for (const sender of senders) {
          const card = document.querySelector(`[data-sender="${sender.id}"] .badge`);
          if (card) {
            card.textContent = sender.status;
            const tone = sender.status === 'connected' ? 'ok' : sender.status === 'qr' || sender.status === 'cooldown' ? 'warn' : 'muted';
            card.className = `badge badge-${tone}`;
          }
        }
      } catch {
        /* keep polling quietly */
      }
    };
    tick();
    timer = setInterval(tick, 4000);
  }
})();

// Derive the slug from the app name while the slug field is untouched.
(() => {
  const slugify = (value) => {
    const out = String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
      .replace(/^-+|-+$/g, '');
    return out || 'app';
  };
  for (const source of document.querySelectorAll('[data-slug-source]')) {
    const key = source.getAttribute('data-slug-source');
    const target = document.querySelector(`[data-slug-target="${key}"]`);
    if (!target) continue;
    let touched = false;
    target.addEventListener('input', () => {
      touched = true;
    });
    source.addEventListener('input', () => {
      if (!touched) target.value = slugify(source.value);
    });
  }
})();

// Show the server's message first in the test console, not just raw JSON.
(() => {
  const box = document.getElementById('test-console');
  if (!box) return;
  const output = document.getElementById('test-output');
  if (!output) return;
  const original = window.fetch;
  window.fetch = async (...args) => {
    const res = await original(...args);
    if (String(args[0]).includes('/test-')) {
      try {
        const clone = res.clone();
        const data = await clone.json();
        if (data && data.ok === false && data.error) {
          const line = document.createElement('div');
          line.className = 'banner banner-err';
          line.textContent = data.error;
          output.replaceWith(line);
          line.id = 'test-output';
        }
      } catch {
        /* not JSON, leave as is */
      }
    }
    return res;
  };
})();

// One-click message templates, same idea as the original's presets.
(() => {
  const PRESETS = {
    clean: [
      '*{{app}}* verification code',
      '',
      '{{otp}}',
      '',
      'Valid for {{minutes}} minutes. If you did not ask for it, ignore this message.',
    ].join('\n'),
    minimal: '{{otp}} is your {{app}} code. It expires in {{minutes}} minutes.',
    security: [
      '*{{app}}* security code',
      '',
      'Your code: {{otp}}',
      '',
      'It expires in {{minutes}} minutes and works once.',
      'Never share it, not even with someone who says they are from {{app}}.',
      'If you did not try to sign in, ignore this message.',
    ].join('\n'),
  };
  const area = document.querySelector('textarea[name="template"]');
  if (!area) return;
  for (const btn of document.querySelectorAll('[data-template-preset]')) {
    btn.addEventListener('click', () => {
      const text = PRESETS[btn.getAttribute('data-template-preset')];
      if (!text) return;
      area.value = text;
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
})();

// Mobile drawer: hamburger opens the sidebar, backdrop or a nav tap closes it.
(() => {
  const sidebar = document.getElementById('sidebar');
  const toggle = document.querySelector('[data-nav-toggle]');
  const backdrop = document.querySelector('[data-nav-close]');
  if (!sidebar || !toggle) return;
  const setOpen = (open) => {
    sidebar.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (backdrop) backdrop.hidden = !open;
    document.body.style.overflow = open ? 'hidden' : '';
  };
  toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('is-open')));
  if (backdrop) backdrop.addEventListener('click', () => setOpen(false));
  for (const link of sidebar.querySelectorAll('a')) link.addEventListener('click', () => setOpen(false));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setOpen(false);
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 1024) setOpen(false);
  });
})();

// Pairing-code countdown on the WhatsApp page.
(() => {
  const box = document.querySelector('.pair-code[data-expires]');
  if (!box) return;
  const label = box.querySelector('[data-countdown]');
  const expires = Number(box.getAttribute('data-expires')) || 0;
  const tick = () => {
    const left = Math.max(0, Math.round((expires - Date.now()) / 1000));
    const mm = Math.floor(left / 60);
    const ss = String(left % 60).padStart(2, '0');
    if (label) label.textContent = `${mm}:${ss}`;
    if (left <= 0) {
      if (label) label.textContent = 'expired';
      box.classList.add('is-expired');
    }
  };
  tick();
  setInterval(tick, 1000);
})();

// API docs: one language at a time, remembered between visits.
(() => {
  const tabs = Array.from(document.querySelectorAll('[data-lang-tab]'));
  if (!tabs.length) return;
  const apply = (lang) => {
    for (const tab of tabs) {
      const on = tab.getAttribute('data-lang-tab') === lang;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-pressed', String(on));
    }
    for (const block of document.querySelectorAll('.code-block[data-lang]')) {
      block.classList.toggle('is-active', block.getAttribute('data-lang') === lang);
    }
    try {
      localStorage.setItem('kgDocsLang', lang);
    } catch {
      /* private mode */
    }
  };
  let saved = 'curl';
  try {
    saved = localStorage.getItem('kgDocsLang') || 'curl';
  } catch {
    /* private mode */
  }
  apply(saved);
  for (const tab of tabs) tab.addEventListener('click', () => apply(tab.getAttribute('data-lang-tab')));
})();

// Theme: dark by default, follows the system until the toggle is used.
(() => {
  const btn = document.querySelector('[data-theme-toggle]');
  if (!btn) return;
  // Dark is the default. Light only when the toggle (or a saved choice) says so.
  const current = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
  const paint = (theme) => {
    btn.textContent = theme === 'light' ? '☾' : '☀';
    btn.setAttribute('aria-label', theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
    btn.setAttribute('title', theme === 'light' ? 'Dark theme' : 'Light theme');
  };
  paint(current());
  btn.addEventListener('click', () => {
    const next = current() === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('kgTheme', next);
    } catch {
      /* private mode */
    }
    paint(next);
  });
})();
