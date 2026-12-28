import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Append-only, hash-chained audit log.
 * Each line: {seq, ts, actor, action, target, detail, ip, prev, hash}
 * hash = sha256(prev + canonical fields) so any edit or deletion breaks the chain.
 */
export function openAudit(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'audit.log');

  function lastEntry() {
    if (!fs.existsSync(file)) return null;
    const content = fs.readFileSync(file, 'utf8').trimEnd();
    if (!content) return null;
    const lines = content.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        continue;
      }
    }
    return null;
  }

  function digest(entry) {
    const canonical = [entry.seq, entry.ts, entry.actor, entry.action, entry.target, entry.detail, entry.ip, entry.prev].join('|');
    return crypto.createHash('sha256').update(canonical).digest('hex');
  }

  function record({ actor = 'system', action, target = '', detail = '', ip = '' }) {
    const prevEntry = lastEntry();
    const entry = {
      seq: (prevEntry?.seq || 0) + 1,
      ts: new Date().toISOString(),
      actor: String(actor).slice(0, 80),
      action: String(action).slice(0, 60),
      target: String(target).slice(0, 120),
      detail: String(detail).slice(0, 400),
      ip: String(ip).slice(0, 60),
      prev: prevEntry?.hash || 'genesis',
    };
    entry.hash = digest(entry);
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    return entry;
  }

  function read({ limit = 100, before } = {}) {
    if (!fs.existsSync(file)) return { entries: [], total: 0 };
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n').filter(Boolean);
    const total = lines.length;
    const end = before ? Math.max(0, lines.findIndex((line) => line.includes(`"seq":${before}`))) : lines.length;
    const slice = lines.slice(Math.max(0, end - limit), end === 0 ? lines.length : end);
    const entries = [];
    for (const line of slice) {
      try {
        entries.push(JSON.parse(line));
      } catch {
        /* skip corrupt line, verify() reports it */
      }
    }
    return { entries: entries.reverse(), total };
  }

  function verify() {
    if (!fs.existsSync(file)) return { ok: true, checked: 0 };
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n').filter(Boolean);
    let prev = 'genesis';
    let seq = 0;
    for (const [index, line] of lines.entries()) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return { ok: false, checked: index, reason: `line ${index + 1} is not valid JSON` };
      }
      if (entry.seq !== seq + 1) return { ok: false, checked: index, reason: `sequence break at line ${index + 1}` };
      if (entry.prev !== prev) return { ok: false, checked: index, reason: `chain break at line ${index + 1}` };
      if (digest(entry) !== entry.hash) return { ok: false, checked: index, reason: `hash mismatch at line ${index + 1}` };
      prev = entry.hash;
      seq = entry.seq;
    }
    return { ok: true, checked: lines.length };
  }

  return { record, read, verify, file };
}
