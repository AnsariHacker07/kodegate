/** Official Meta WhatsApp Cloud API (template message with the OTP in the body parameter). */
export function createCloudProvider({ apiVersion, phoneNumberId, accessToken, templateName, templateLang }) {
  const base = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

  return {
    name: 'cloud',
    channel: 'whatsapp',
    async ready() {
      return Boolean(phoneNumberId && accessToken);
    },
    status() {
      return { name: 'cloud', ready: Boolean(phoneNumberId && accessToken), detail: 'Meta WhatsApp Cloud API' };
    },
    async send({ to, otp }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetch(base, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to,
            type: 'template',
            template: {
              name: templateName,
              language: { code: templateLang },
              components: [{ type: 'body', parameters: [{ type: 'text', text: otp }] }],
            },
          }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data?.error?.message || `Meta API error ${res.status}`);
          err.status = 502;
          throw err;
        }
        return { id: data?.messages?.[0]?.id || null, channel: 'whatsapp' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
