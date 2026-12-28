import { newId, randomToken, hmacHex, safeEqualDigest, encryptString, decryptString } from '../lib/crypto.js';
import {
  deriveSlug,
  validateName,
  validateSlug,
  validateInt,
  validateTemplate,
  parseIpList,
  validateWebhookUrl,
  assert,
  ValidationError,
} from '../lib/validate.js';

export const DEFAULT_TEMPLATE = [
  '*{{app}}* verification code',
  '',
  '{{otp}}',
  '',
  'Valid for {{minutes}} minutes. If you did not ask for it, ignore this message.',
].join('\n');

export const SCOPES = ['otp:send', 'otp:verify', 'usage:read'];

function normalizeConfig(input = {}, fallback = {}, defaults) {
  const cfg = {
    otpLength: validateInt(input.otpLength ?? fallback.otpLength, { field: 'otpLength', min: 4, max: 8, fallback: defaults.otpLength }),
    ttlSeconds: validateInt(input.ttlSeconds ?? fallback.ttlSeconds, { field: 'ttlSeconds', min: 60, max: 3600, fallback: defaults.ttlSeconds }),
    maxAttempts: validateInt(input.maxAttempts ?? fallback.maxAttempts, { field: 'maxAttempts', min: 1, max: 10, fallback: defaults.maxAttempts }),
    resendCooldownSeconds: validateInt(input.resendCooldownSeconds ?? fallback.resendCooldownSeconds, {
      field: 'resendCooldownSeconds',
      min: 0,
      max: 3600,
      fallback: defaults.resendCooldownSeconds,
    }),
    dailyCapPerPhone: validateInt(input.dailyCapPerPhone ?? fallback.dailyCapPerPhone, {
      field: 'dailyCapPerPhone',
      min: 1,
      max: 100,
      fallback: defaults.dailyCapPerPhone,
    }),
    hourlyQuota: validateInt(input.hourlyQuota ?? fallback.hourlyQuota, { field: 'hourlyQuota', min: 1, max: 100000, fallback: defaults.hourlyQuota }),
    defaultCountryCode: String(input.defaultCountryCode ?? fallback.defaultCountryCode ?? defaults.defaultCountryCode).replace(/\D/g, '').slice(0, 4) || defaults.defaultCountryCode,
    template: validateTemplate(input.template ?? fallback.template ?? DEFAULT_TEMPLATE),
    otpStyle: ['grouped', 'spaced', 'plain'].includes(String(input.otpStyle ?? fallback.otpStyle ?? defaults.otpStyle))
      ? String(input.otpStyle ?? fallback.otpStyle ?? defaults.otpStyle)
      : 'plain',
    boldOtp: input.boldOtp !== undefined ? Boolean(input.boldOtp) : Boolean(fallback.boldOtp ?? defaults.boldOtp),
    // Which linked number sends this app's codes: 'auto' (least recently used),
    // 'random' (any ready number) or a specific sender id.
    sendFrom: ['auto', 'random'].includes(String(input.sendFrom ?? fallback.sendFrom))
      ? String(input.sendFrom ?? fallback.sendFrom)
      : String(input.sendFrom ?? fallback.sendFrom ?? 'auto') || 'auto',
    ipAllowlist: input.ipAllowlist !== undefined ? parseIpList(input.ipAllowlist) : fallback.ipAllowlist || [],
  };

  const webhookInput = input.webhook ?? fallback.webhook ?? {};
  cfg.webhook = {
    enabled: Boolean(webhookInput.enabled),
    url: webhookInput.url ? validateWebhookUrl(webhookInput.url, { field: 'webhook.url' }) : '',
    onVerify: webhookInput.onVerify !== false,
    onSend: Boolean(webhookInput.onSend),
  };
  cfg.webhook.insecure = Boolean(cfg.webhook.url && cfg.webhook.url.startsWith('http://'));
  if (cfg.webhook.enabled && !cfg.webhook.url) throw new ValidationError('Webhook URL is required when the webhook is enabled.', 'webhook.url');
  return cfg;
}

export function createApps({ db, masterKey, config }) {
  const defaults = {
    otpLength: config.otp.length,
    ttlSeconds: config.otp.ttlSeconds,
    maxAttempts: config.otp.maxAttempts,
    resendCooldownSeconds: config.otp.resendCooldownSeconds,
    dailyCapPerPhone: config.otp.dailyCapPerPhone,
    hourlyQuota: config.otp.appHourlyQuota,
    defaultCountryCode: config.otp.defaultCountryCode,
    otpStyle: 'plain',
    boldOtp: false,
    sendFrom: 'auto',
  };

  function list() {
    return db.data.apps.filter((a) => !a.deletedAt);
  }

  function get(id) {
    const app = db.data.apps.find((a) => a.id === id && !a.deletedAt);
    return app || null;
  }

  function getBySlug(slug) {
    return db.data.apps.find((a) => a.slug === slug && !a.deletedAt) || null;
  }

  function publicApp(app) {
    if (!app) return null;
    return {
      id: app.id,
      name: app.name,
      slug: app.slug,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
      config: {
        ...app.config,
        webhook: { ...app.config.webhook, hasSecret: Boolean(app.webhookSecretEnc) },
      },
      keyCount: db.data.apiKeys.filter((k) => k.appId === app.id && !k.revokedAt).length,
    };
  }

  function create({ name, slug, ...rest }) {
    const cleanName = validateName(name);
    const cleanSlug = validateSlug(slug && String(slug).trim() ? slug : deriveSlug(cleanName));
    assert(!getBySlug(cleanSlug), 'That slug is already in use.', 'slug');
    const cfg = normalizeConfig(rest, {}, defaults);
    const now = new Date().toISOString();
    const app = {
      id: newId('app'),
      name: cleanName,
      slug: cleanSlug,
      config: cfg,
      webhookSecretEnc: rest.webhookSecret ? encryptSecret(rest.webhookSecret) : null,
      createdAt: now,
      updatedAt: now,
    };
    db.mutate((data) => {
      data.apps.push(app);
    });
    return app;
  }

  function update(id, patch) {
    const app = get(id);
    assert(app, 'App not found.', 'id');
    if (patch.name !== undefined) app.name = validateName(patch.name);
    if (patch.slug !== undefined) {
      const slug = validateSlug(patch.slug);
      const existing = getBySlug(slug);
      assert(!existing || existing.id === id, 'That slug is already in use.', 'slug');
      app.slug = slug;
    }
    const nextConfig = normalizeConfig(patch, app.config, defaults);
    db.mutate(() => {
      app.config = nextConfig;
      app.updatedAt = new Date().toISOString();
      if (patch.webhookSecret !== undefined) {
        app.webhookSecretEnc = patch.webhookSecret ? encryptSecret(patch.webhookSecret) : null;
      }
    });
    return app;
  }

  function remove(id) {
    const app = get(id);
    assert(app, 'App not found.', 'id');
    db.mutate((data) => {
      app.deletedAt = new Date().toISOString();
      for (const key of data.apiKeys) if (key.appId === id) key.revokedAt = key.revokedAt || app.deletedAt;
      data.challenges = data.challenges.filter((c) => c.appId !== id);
    });
    return app;
  }

  function encryptSecret(value) {
    return encryptString(masterKey, value);
  }

  function keyToken(keyId, secret) {
    return `kg_${keyId}_${secret}`;
  }

  function createKey(appId, { name = 'API key', scopes = ['otp:send', 'otp:verify'] } = {}) {
    const app = get(appId);
    assert(app, 'App not found.', 'appId');
    const active = db.data.apiKeys.filter((k) => k.appId === appId && !k.revokedAt);
    assert(active.length < 20, 'An app can have at most 20 active keys.', 'keys');
    const scopeList = (Array.isArray(scopes) ? scopes : [scopes]).filter((s) => SCOPES.includes(s));
    assert(scopeList.length > 0, 'Pick at least one scope.', 'scopes');
    const keyId = randomToken(6).replace(/[-_]/g, '').slice(0, 10);
    const secret = randomToken(32);
    const record = {
      id: keyId,
      appId,
      name: validateName(name, { field: 'name', min: 1, max: 40 }),
      hash: hmacHex(masterKey, `apikey|${secret}`),
      prefix: `kg_${keyId}_${secret.slice(-4)}`,
      scopes: scopeList,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    };
    db.mutate((data) => {
      data.apiKeys.push(record);
    });
    return { key: record, token: keyToken(keyId, secret) };
  }

  function listKeys(appId) {
    return db.data.apiKeys
      .filter((k) => k.appId === appId)
      .map((k) => ({ ...k, hash: undefined }));
  }

  function revokeKey(appId, keyId) {
    const key = db.data.apiKeys.find((k) => k.appId === appId && k.id === keyId);
    assert(key, 'Key not found.', 'keyId');
    db.mutate(() => {
      key.revokedAt = key.revokedAt || new Date().toISOString();
    });
    return key;
  }

  /** Authenticates a bearer token. Returns { app, key } or { error }. */
  function authenticate(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.trim() === '') return { error: 'missing_key' };
    if (rawToken.length < 20 || rawToken.length > 200) return { error: 'malformed_key' };
    const match = /^kg_([A-Za-z0-9]{6,16})_([A-Za-z0-9_-]{20,})$/.exec(rawToken.trim());
    if (!match) return { error: 'malformed_key' };
    const [, keyId, secret] = match;
    const key = db.data.apiKeys.find((k) => k.id === keyId);
    if (!key) return { error: 'unknown_key' };
    if (key.revokedAt) return { error: 'revoked_key' };
    const candidate = Buffer.from(hmacHex(masterKey, `apikey|${secret}`), 'utf8');
    const expected = Buffer.from(key.hash, 'utf8');
    if (!safeEqualDigest(candidate, expected)) return { error: 'bad_key' };
    const app = get(key.appId);
    if (!app) return { error: 'app_disabled' };
    if (!key.lastUsedAt || Date.now() - Date.parse(key.lastUsedAt) > 60_000) {
      db.mutate(() => {
        key.lastUsedAt = new Date().toISOString();
      });
    }
    return { app, key };
  }

  function webhookSecret(app) {
    return app.webhookSecretEnc ? decryptString(masterKey, app.webhookSecretEnc) : null;
  }

  return { list, get, getBySlug, publicApp, create, update, remove, createKey, listKeys, revokeKey, authenticate, webhookSecret, defaults };
}
