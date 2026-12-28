import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import crypto from 'node:crypto';
import { config, loadMasterKey } from '../src/config.js';
import { openDb } from '../src/core/db.js';
import { openAudit } from '../src/core/audit.js';
import { hashPassword } from '../src/lib/crypto.js';

const db = openDb(config.dataDir);
const audit = openAudit(config.dataDir);

async function ask(question, { hidden = false } = {}) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  if (!hidden) {
    const answer = await rl.question(question);
    rl.close();
    return answer.trim();
  }
  stdout.write(question);
  const wasRaw = stdin.isRaw;
  stdin.setRawMode?.(true);
  let value = '';
  for await (const chunk of stdin) {
    const char = chunk.toString('utf8');
    if (char === '\r' || char === '\n') break;
    if (char === '\u0003') {
      stdout.write('\n');
      process.exit(1);
    }
    if (char === '\u007f') {
      value = value.slice(0, -1);
      continue;
    }
    value += char;
  }
  stdin.setRawMode?.(Boolean(wasRaw));
  stdout.write('\n');
  rl.close();
  return value;
}

function generatePassword() {
  return crypto.randomBytes(18).toString('base64url');
}

async function main() {
  loadMasterKey(); // make sure a development master key exists before we store hashes
  if (db.data.admin) {
    console.log(`An admin already exists (${db.data.admin.user}). Delete ${config.dataDir}/db.json to start over.`);
    process.exit(1);
  }

  const user = (await ask(`Admin username [${config.admin.user}]: `)) || config.admin.user;
  let password = '';
  if (stdin.isTTY) {
    password = await ask('Admin password (12+ chars, blank to generate): ', { hidden: true });
  }
  let generated = false;
  if (!password) {
    password = generatePassword();
    generated = true;
  }
  if (password.length < 12) {
    console.error('Password must be at least 12 characters.');
    process.exit(1);
  }

  db.mutate((data) => {
    data.admin = {
      user,
      passwordHash: hashPassword(password),
      totp: null,
      recoveryCodes: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      passwordChangedAt: new Date().toISOString(),
    };
  });
  audit.record({ actor: 'cli', action: 'admin.created', target: user, detail: 'create-admin script' });

  console.log(`\nAdmin "${user}" created.`);
  if (generated) console.log(`Generated password (shown once): ${password}`);
  console.log('Sign in at /login, then turn on two-factor in Settings.\n');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
