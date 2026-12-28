import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;

function int(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}: expected an integer between ${min} and ${max}`);
  }
  return n;
}

function bool(name, fallback) {
  const raw = (env[name] || '').toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`Invalid ${name}: expected a boolean`);
}

function list(name) {
  return (env[name] || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export const rootDir = path.resolve(import.meta.dirname, '..');

// Minimal .env loader: KEY=value lines, never overriding a real environment variable.
// Keeps the core dependency-free while letting `cp .env.example .env` do what it says.
const envFile = path.join(rootDir, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!(match[1] in process.env)) process.env[match[1]] = value;
  }
}

export const isProduction = env.NODE_ENV === 'production';

export const config = {
  env: env.NODE_ENV || 'development',
  isProduction,
  host: env.HOST || '0.0.0.0',
  port: int('PORT', 3000, { min: 1, max: 65535 }),
  publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
  // Numbers that must never be linked as a sender, digits only, comma separated.
  blockedPairingNumbers: env.BLOCKED_PAIRING_NUMBERS || '',
  dataDir: path.resolve(rootDir, env.DATA_DIR || 'data'),
  trustProxy: (() => {
    const raw = env.TRUST_PROXY || '0';
    if (raw === 'loopback') return 'loopback';
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw new Error('Invalid TRUST_PROXY');
    return n;
  })(),
  allowedOrigins: list('ALLOWED_ORIGINS'),
  cookieSecure: bool('COOKIE_SECURE', isProduction),
  session: {
    ttlMinutes: int('SESSION_TTL_MINUTES', 720, { min: 5, max: 60 * 24 * 30 }),
    idleMinutes: int('SESSION_IDLE_MINUTES', 30, { min: 1, max: 60 * 24 }),
  },
  otp: {
    defaultCountryCode: (env.DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, ''),
    length: int('OTP_LENGTH', 6, { min: 4, max: 8 }),
    ttlSeconds: int('OTP_TTL_SECONDS', 300, { min: 60, max: 3600 }),
    maxAttempts: int('OTP_MAX_ATTEMPTS', 5, { min: 1, max: 10 }),
    resendCooldownSeconds: int('OTP_RESEND_COOLDOWN_SECONDS', 60, { min: 0, max: 3600 }),
    dailyCapPerPhone: int('OTP_DAILY_CAP_PER_PHONE', 6, { min: 1, max: 100 }),
    appHourlyQuota: int('APP_HOURLY_QUOTA', 200, { min: 1, max: 100000 }),
  },
  provider: {
    name: (env.WHATSAPP_PROVIDER || 'console').toLowerCase(),
    webhookUrl: env.WHATSAPP_WEBHOOK_URL || '',
    webhookSecret: env.WHATSAPP_WEBHOOK_SECRET || '',
    apiVersion: env.WHATSAPP_API_VERSION || 'v21.0',
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || '',
    accessToken: env.WHATSAPP_ACCESS_TOKEN || '',
    templateName: env.WHATSAPP_TEMPLATE_NAME || 'otp_verification',
    templateLang: env.WHATSAPP_TEMPLATE_LANG || 'en_US',
    baileys: {
      minDelayMs: int('BAILEYS_MIN_DELAY_MS', 2500, { min: 500, max: 60000 }),
      maxDelayMs: int('BAILEYS_MAX_DELAY_MS', 7500, { min: 1000, max: 120000 }),
      maxPerHour: int('BAILEYS_MAX_PER_HOUR', 30, { min: 1, max: 500 }),
      dailyCap: int('BAILEYS_DAILY_CAP', 150, { min: 1, max: 5000 }),
    },
  },
  admin: {
    user: env.ADMIN_USER || 'admin',
    bootstrapPassword: env.ADMIN_PASSWORD || '',
  },
};

const VALID_PROVIDERS = ['console', 'webhook', 'cloud', 'baileys'];

export function loadMasterKey() {
  const raw = (env.MASTER_KEY || '').trim();
  if (raw) {
    const buf = /^[0-9a-f]{64,}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64url');
    if (buf.length < 32) throw new Error('MASTER_KEY must decode to at least 32 bytes');
    return buf;
  }
  if (isProduction) {
    throw new Error(
      'MASTER_KEY is required in production. Generate one with:\n' +
        '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"'
    );
  }
  // Development only: persist a generated key so restarts keep sessions/OTPs valid.
  const keyPath = path.join(config.dataDir, '.master-key');
  fs.mkdirSync(config.dataDir, { recursive: true });
  if (fs.existsSync(keyPath)) {
    const saved = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64url');
    if (saved.length >= 32) return saved;
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, generated.toString('base64url'), { mode: 0o600 });
  console.warn('[kodegate] MASTER_KEY not set; generated a development key at data/.master-key');
  return generated;
}

export function validateConfig(masterKey) {
  const problems = [];
  if (!VALID_PROVIDERS.includes(config.provider.name)) {
    problems.push(`WHATSAPP_PROVIDER must be one of ${VALID_PROVIDERS.join(', ')}`);
  }
  if (config.provider.name === 'webhook' && !config.provider.webhookUrl) {
    problems.push('WHATSAPP_WEBHOOK_URL is required when WHATSAPP_PROVIDER=webhook');
  }
  if (config.provider.name === 'cloud' && (!config.provider.phoneNumberId || !config.provider.accessToken)) {
    problems.push('WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN are required when WHATSAPP_PROVIDER=cloud');
  }
  if (isProduction) {
    if (config.provider.name === 'console') problems.push('WHATSAPP_PROVIDER=console is not allowed in production');
    if (!config.cookieSecure) problems.push('COOKIE_SECURE cannot be off in production');
    if (config.admin.bootstrapPassword && config.admin.bootstrapPassword.length < 12) {
      problems.push('ADMIN_PASSWORD must be at least 12 characters');
    }
  }
  if (masterKey.length < 32) problems.push('MASTER_KEY must be at least 32 bytes');
  if (problems.length) {
    throw new Error(`Configuration problems:\n  - ${problems.join('\n  - ')}`);
  }
}
