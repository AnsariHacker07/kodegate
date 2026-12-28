import { hmacHex } from '../lib/crypto.js';

/**
 * Generic bridge provider. POSTs {to, text} to your own gateway (a Baileys bridge,
 * an SMS provider, Twilio, MSG91, whatever) with an HMAC signature so the bridge can
 * reject anything that did not come from KodeGate.
 */
export function createWebhookProvider({ url, secret }) {
  async function post(payload) {
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'KodeGate/1.0',
          'X-KodeGate-Signature': `t=${timestamp},v1=${hmacHex(secret || 'kodegate', `${timestamp}.${body}`)}`,
        },
        body,
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
      if (!res.ok) {
        const err = new Error(`Bridge responded ${res.status}`);
        err.status = 502;
        throw err;
      }
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: 'webhook',
    channel: 'whatsapp',
    async ready() {
      return Boolean(url);
    },
    status() {
      return { name: 'webhook', ready: Boolean(url), detail: url ? `bridge: ${new URL(url).host}` : 'no bridge configured' };
    },
    async send({ to, text }) {
      const result = await post({ to, text, service: 'whatsapp' });
      return { id: result.id || `wh_${Date.now().toString(36)}`, channel: 'whatsapp' };
    },
  };
}
