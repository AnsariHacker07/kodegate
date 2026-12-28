import { config } from '../src/config.js';
import { openAudit } from '../src/core/audit.js';

const audit = openAudit(config.dataDir);
const result = audit.verify();
if (result.ok) {
  console.log(`Audit chain intact across ${result.checked} entries.`);
  process.exit(0);
}
console.error(`Audit chain broken: ${result.reason} (checked ${result.checked})`);
process.exit(1);
