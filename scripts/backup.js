#!/usr/bin/env node
/**
 * Copies the data folder (database, audit log, WhatsApp sessions) into a
 * timestamped folder under backups/. Plain files, no archive tool needed:
 * copy it back to restore.
 *
 *   npm run backup                 -> backups/kodegate-YYYYMMDD-HHMMSS/
 *   npm run backup -- --out /mnt/x -> /mnt/x/kodegate-YYYYMMDD-HHMMSS/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outRoot = outIndex >= 0 && args[outIndex + 1] ? path.resolve(args[outIndex + 1]) : path.join(root, 'backups');

const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'data');

function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function copyTree(from, to, files) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyTree(src, dst, files);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
      const size = fs.statSync(dst).size;
      files.push({ path: path.relative(from, src), bytes: size });
    }
  }
}

if (!fs.existsSync(dataDir)) {
  console.error(`Nothing to back up: ${dataDir} does not exist yet. Start the app once first.`);
  process.exit(1);
}

const target = path.join(outRoot, `kodegate-${stamp()}`);
const files = [];
copyTree(dataDir, target, files);

const manifest = {
  createdAt: new Date().toISOString(),
  source: dataDir,
  version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  files,
  totalBytes: files.reduce((sum, f) => sum + f.bytes, 0),
};
fs.writeFileSync(path.join(target, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const kb = Math.round(manifest.totalBytes / 1024);
console.log(`Backed up ${files.length} file(s), ${kb} KB, to:\n  ${target}`);
console.log('\nRestore: stop the app, copy the contents of that folder back into the data folder, start again.');
