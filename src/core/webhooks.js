import { hmacHex } from '../lib/crypto.js';

/**
 * Signed webhook delivery: X-KodeGate-Signature: t=<unix>,v1=<hex hmac(secret, `${t}.${body}`)>
 * Three attempts with backoff. Failures are logged, never thrown at the caller.
 */
export function createWebhooks({ log = console }) {
  async function post(url, body, secret, headers = {}) {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = secret ? hmacHex(secret, `${timestamp}.${body}`) : '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'KodeGate/1.0',
          'X-KodeGate-Timestamp': String(timestamp),
          ...(signature ? { 'X-KodeGate-Signature': `t=${timestamp},v1=${signature}` } : {}),
          ...headers,
        },
        body,
        signal: controller.signal,
      });
      return { ok: res.ok, status: res.status };
    } finally {
      clearTimeout(timer);
    }
  }

  async function deliver({ url, secret, event, payload, idempotencyKey }) {
    if (!url) return { ok: false, reason: 'no_url' };
    const body = JSON.stringify({ event, id: idempotencyKey, sentAt: new Date().toISOString(), data: payload });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const result = await post(url, body, secret);
        if (result.ok) return { ok: true, status: result.status, attempt };
        log.warn(`[kodegate] webhook ${event} -> ${result.status} (attempt ${attempt})`);
      } catch (err) {
        log.warn(`[kodegate] webhook ${event} failed: ${err.message} (attempt ${attempt})`);
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
    return { ok: false, reason: 'delivery_failed' };
  }

  return { deliver, post };
}
