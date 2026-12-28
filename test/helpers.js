import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { buildCore, createHttpServer } from '../src/app.js';

export const silentLog = { info() {}, warn() {}, error() {}, log() {} };

export const MASTER_KEY = Buffer.alloc(32, 7);

export function fakeProvider() {
  const sent = [];
  return {
    name: 'console',
    channel: 'console',
    sent,
    async ready() {
      return true;
    },
    status() {
      return { name: 'console', ready: true, detail: 'test sink' };
    },
    async send(payload) {
      sent.push(payload);
      return { id: `test_${sent.length}`, channel: 'console' };
    },
  };
}

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kodegate-test-'));
}

export async function makeCore(overrides = {}) {
  const { provider: providerOverride, ...configOverrides } = overrides;
  const dataDir = configOverrides.dataDir || tempDir();
  const config = {
    ...baseConfig,
    dataDir,
    isProduction: false,
    cookieSecure: false,
    admin: { user: 'admin', bootstrapPassword: 'test-password-123' },
    otp: { ...baseConfig.otp, resendCooldownSeconds: 60, dailyCapPerPhone: 6, hourlyQuota: 200 },
    ...configOverrides,
  };
  const provider = providerOverride || fakeProvider();
  const core = await buildCore({ config, masterKey: MASTER_KEY, provider, log: silentLog });
  return { core, dataDir, provider };
}

export async function startServer(core) {
  const server = createHttpServer(core, { log: silentLog });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

export function cookieJar() {
  const jar = new Map();
  return {
    store(res) {
      const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const line of raw) {
        const [pair] = line.split(';');
        const eq = pair.indexOf('=');
        jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
    header() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    get(name) {
      return jar.get(name);
    },
    clear() {
      jar.clear();
    },
  };
}

export function extractCsrf(html) {
  const match = /name="_csrf" value="([^"]+)"/.exec(html);
  return match ? match[1] : '';
}

export function formBody(obj) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value)) for (const v of value) params.append(key, v);
    else params.set(key, value);
  }
  return params.toString();
}
