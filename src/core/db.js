import fs from 'node:fs';
import path from 'node:path';

const DB_VERSION = 1;

function emptyDb() {
  return {
    version: DB_VERSION,
    createdAt: new Date().toISOString(),
    admin: null,
    apps: [],
    apiKeys: [],
    challenges: [],
    sessions: [],
    senders: [],
    usage: {},
    phoneUsage: {},
    idempotency: {},
  };
}

function hydrate(parsed) {
  const base = emptyDb();
  if (!parsed || typeof parsed !== 'object') return base;
  const merged = {
    ...base,
    ...parsed,
    version: DB_VERSION,
    apps: Array.isArray(parsed.apps) ? parsed.apps : [],
    apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
    challenges: Array.isArray(parsed.challenges) ? parsed.challenges : [],
    sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    senders: Array.isArray(parsed.senders) ? parsed.senders : [],
    usage: parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : {},
    phoneUsage: parsed.phoneUsage && typeof parsed.phoneUsage === 'object' ? parsed.phoneUsage : {},
    idempotency: parsed.idempotency && typeof parsed.idempotency === 'object' ? parsed.idempotency : {},
  };
  return merged;
}

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'db.json');
  const backup = path.join(dataDir, 'db.json.bak');

  let data;
  for (const candidate of [file, backup]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      data = hydrate(JSON.parse(fs.readFileSync(candidate, 'utf8')));
      break;
    } catch (err) {
      console.error(`[kodegate] could not read ${candidate}: ${err.message}`);
    }
  }
  if (!data) data = emptyDb();

  let lastBackup = 0;

  function save() {
    const tmp = `${file}.tmp`;
    const payload = JSON.stringify(data, null, 2);
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, payload);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    const now = Date.now();
    if (now - lastBackup > 60_000) {
      lastBackup = now;
      try {
        fs.copyFileSync(file, backup);
      } catch {
        /* backup is best effort */
      }
    }
  }

  function mutate(fn) {
    const result = fn(data);
    save();
    return result;
  }

  /** Drops expired ephemeral records; returns the number removed. */
  function prune(now = Date.now()) {
    const before =
      data.challenges.length + data.sessions.length + Object.keys(data.idempotency).length;
    data.challenges = data.challenges.filter((c) => c.expiresAt > now && c.attempts < 1000);
    data.sessions = data.sessions.filter((s) => s.expiresAt > now);
    for (const [key, rec] of Object.entries(data.idempotency)) {
      if (rec.expiresAt <= now) delete data.idempotency[key];
    }
    const cutoff = new Date(now - 40 * 24 * 3600 * 1000).toISOString().slice(0, 13);
    for (const [appId, buckets] of Object.entries(data.usage)) {
      for (const key of Object.keys(buckets)) {
        if (key.startsWith('h:') && key.slice(2) < cutoff) delete buckets[key];
      }
      if (Object.keys(buckets).length === 0) delete data.usage[appId];
    }
    const after =
      data.challenges.length + data.sessions.length + Object.keys(data.idempotency).length;
    return before - after;
  }

  if (!fs.existsSync(file)) save();

  return { data, save, mutate, prune, file };
}
