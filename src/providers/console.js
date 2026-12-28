import { maskPhone } from '../lib/crypto.js';

/** Development provider: writes the message to stdout, never leaves the box. */
export function createConsoleProvider({ log = console } = {}) {
  return {
    name: 'console',
    channel: 'console',
    async ready() {
      return true;
    },
    status() {
      return { name: 'console', ready: true, detail: 'development sink - messages are only logged' };
    },
    async send({ to, text }) {
      log.info(`[kodegate:console] -> ${maskPhone(to)}\n${text.replace(/\n/g, '\n    ')}`);
      return { id: `console_${Date.now().toString(36)}`, channel: 'console' };
    },
  };
}
