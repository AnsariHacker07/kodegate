/** Global runtime settings, editable from the dashboard, defaulted from env. */
import { encryptString, decryptString } from '../lib/crypto.js';
import { validateWebhookUrl } from '../lib/validate.js';

export function createSettings({ db, config, masterKey = null }) {
  const DEFAULTS = {
    provider: null,
    alertWebhookUrl: '',
    ipAllowlistEnabled: false,
    ipAllowlist: [],
    spintaxEnabled: true,
    recipientCooldownSeconds: config.otp.resendCooldownSeconds,
    minDelayMs: config.provider.baileys.minDelayMs,
    maxDelayMs: config.provider.baileys.maxDelayMs,
    maxPerHour: config.provider.baileys.maxPerHour,
    dailyCap: config.provider.baileys.dailyCap,
  };

  function get() {
    if (!db.data.settings) db.data.settings = {};
    return { ...DEFAULTS, ...db.data.settings };
  }

  function update(patch = {}) {
    const current = get();
    const next = { ...current };
    if (patch.alertWebhookUrl !== undefined) {
      const raw = String(patch.alertWebhookUrl || '').trim();
      next.alertWebhookUrl = raw ? validateWebhookUrl(raw, { field: 'alertWebhookUrl' }) : '';
    }
    if (patch.alertWebhookSecret !== undefined) {
      const raw = String(patch.alertWebhookSecret || '');
      if (!raw) next.alertWebhookSecretEnc = null;
      else if (masterKey) next.alertWebhookSecretEnc = encryptString(masterKey, raw);
    }
    if (patch.provider !== undefined) {
      const allowed = ['baileys', 'console', 'webhook', 'cloud'];
      if (patch.provider === null || patch.provider === '') next.provider = null;
      else if (!allowed.includes(patch.provider))
        throw Object.assign(new Error(`Provider must be one of ${allowed.join(', ')}`), { status: 400 });
      else next.provider = patch.provider;
    }
    if (patch.ipAllowlistEnabled !== undefined) next.ipAllowlistEnabled = Boolean(patch.ipAllowlistEnabled);
    if (patch.ipAllowlist !== undefined) next.ipAllowlist = Array.isArray(patch.ipAllowlist) ? patch.ipAllowlist : [];
    if (patch.spintaxEnabled !== undefined) next.spintaxEnabled = Boolean(patch.spintaxEnabled);
    for (const key of ['recipientCooldownSeconds', 'minDelayMs', 'maxDelayMs', 'maxPerHour', 'dailyCap']) {
      if (patch[key] !== undefined) {
        const n = Number(patch[key]);
        if (!Number.isFinite(n) || n < 0) throw Object.assign(new Error(`${key} must be a positive number`), { status: 400 });
        next[key] = Math.floor(n);
      }
    }
    db.mutate((data) => {
      data.settings = next;
    });
    return next;
  }

  /** Secret used to sign sender alerts, or '' when none is set. */
  function alertSecret() {
    const enc = get().alertWebhookSecretEnc;
    if (!enc || !masterKey) return '';
    try {
      return decryptString(masterKey, enc);
    } catch {
      return '';
    }
  }

  function alertTarget() {
    const s = get();
    return { url: s.alertWebhookUrl || '', secret: alertSecret(), hasSecret: Boolean(s.alertWebhookSecretEnc) };
  }

  return { get, update, alertSecret, alertTarget, DEFAULTS };
}
