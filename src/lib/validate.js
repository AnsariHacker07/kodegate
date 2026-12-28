/** Input validation helpers. Every value that reaches storage passes through here. */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;

export class ValidationError extends Error {
  constructor(message, field) {
    super(message);
    this.status = 400;
    this.field = field;
  }
}

export function assert(condition, message, field) {
  if (!condition) throw new ValidationError(message, field);
}

/**
 * Normalizes a phone number to digits-only E.164 form (no plus sign).
 * Accepts "+91 98765 43210", "09876543210", "9876543210" with a default country code.
 */
export function normalizePhone(raw, defaultCountryCode = '91') {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  let value = String(raw).trim();
  if (!value) return null;
  const hadPlus = value.startsWith('+');
  value = value.replace(/[\s()\-.]/g, '');
  if (!/^\+?\d+$/.test(value)) return null;
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!hadPlus && digits.length === 10) digits = `${defaultCountryCode}${digits}`;
  if (!hadPlus && digits.length === 11 && digits.startsWith('0')) digits = `${defaultCountryCode}${digits.slice(1)}`;
  if (digits.length < 8 || digits.length > 15) return null;
  if (digits.startsWith('0')) return null;
  return digits;
}

/** Formats digits for display: 919876543210 -> "+91 98765 43210". */
export function formatPhone(digits, defaultCountryCode = '91') {
  const clean = String(digits || '').replace(/\D/g, '');
  if (!clean) return '';
  const cc = String(defaultCountryCode);
  if (clean.length === cc.length + 10 && clean.startsWith(cc)) {
    const rest = clean.slice(cc.length);
    return `+${cc} ${rest.slice(0, 5)} ${rest.slice(5)}`;
  }
  return `+${clean}`;
}

/** Turns a name into a safe slug: lowercase, unsafe runs to single dashes, 2-32 chars. */
export function deriveSlug(name) {
  const slug = String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/^-+|-+$/g, '');
  return slug || 'app';
}

export function validateSlug(raw) {
  const slug = String(raw || '').trim().toLowerCase();
  assert(SLUG_RE.test(slug), 'Slug must be 2-32 characters: lowercase letters, digits and dashes.', 'slug');
  return slug;
}

export function validateName(raw, { field = 'name', min = 2, max = 60 } = {}) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
  assert(name.length >= min && name.length <= max, `Name must be ${min}-${max} characters.`, field);
  assert(!/[\u0000-\u001f<>]/.test(name), 'Name contains invalid characters.', field);
  return name;
}

/** Hosts and ranges a webhook must never point at: localhost, private nets, cloud metadata. */
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  '169.254.169.254',
]);

function isPrivateIPv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local, includes cloud metadata
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  return false;
}

function isPrivateIPv6(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::1' || h === '::') return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true; // unique local
  if (h.startsWith('fe80')) return true; // link-local
  if (h.startsWith('::ffff:')) return isPrivateIPv4(h.slice(7));
  return false;
}

/**
 * Webhook URLs are fetched by the server, so they are an SSRF surface: refuse
 * anything that points back inside the host or at a cloud metadata endpoint.
 */
export function validateWebhookUrl(raw, { field = 'webhook.url' } = {}) {
  const value = validateUrl(raw, { field });
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  const bare = host.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ValidationError('Webhook URL must be a public address, not localhost or an internal name.', field);
  }
  if (isPrivateIPv4(bare) || isPrivateIPv6(bare)) {
    throw new ValidationError('Webhook URL must be a public address, not a private or link-local IP.', field);
  }
  return value;
}

export function validateUrl(raw, { field = 'url', protocols = ['http:', 'https:'] } = {}) {
  const value = String(raw ?? '').trim();
  assert(value.length > 0 && value.length <= 2048, 'URL is required (max 2048 characters).', field);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError('URL is not valid.', field);
  }
  assert(protocols.includes(url.protocol), `URL must use ${protocols.join(' or ')}.`, field);
  assert(!url.username && !url.password, 'URL must not embed credentials.', field);
  return url.toString();
}

export function validateInt(raw, { field, min, max, fallback }) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  assert(Number.isInteger(n) && n >= min && n <= max, `${field} must be an integer between ${min} and ${max}.`, field);
  return n;
}

export function validateTemplate(raw) {
  const tpl = String(raw ?? '');
  assert(tpl.length >= 10 && tpl.length <= 1000, 'Message template must be 10-1000 characters.', 'template');
  assert(tpl.includes('{{otp}}'), 'Message template must contain the {{otp}} placeholder.', 'template');
  return tpl;
}

export function validateIpRule(raw) {
  const value = String(raw ?? '').trim();
  assert(value.length > 0 && value.length <= 64, 'IP rule is empty or too long.', 'ipAllowlist');
  if (value.includes('/')) {
    const [base, prefixRaw] = value.split('/');
    const prefix = Number(prefixRaw);
    assert(Number.isInteger(prefix), 'CIDR prefix must be a number.', 'ipAllowlist');
    if (base.includes(':')) {
      assert(prefix >= 0 && prefix <= 128, 'IPv6 CIDR prefix must be 0-128.', 'ipAllowlist');
    } else {
      assert(prefix >= 0 && prefix <= 32, 'IPv4 CIDR prefix must be 0-32.', 'ipAllowlist');
      assert(/^(\d{1,3}\.){3}\d{1,3}$/.test(base), 'CIDR base must be an IPv4 address.', 'ipAllowlist');
      for (const octet of base.split('.')) assert(Number(octet) <= 255, 'CIDR base octet out of range.', 'ipAllowlist');
    }
    return `${base}/${prefix}`;
  }
  assert(/^[0-9a-fA-F:.]+$/.test(value), 'IP rule must be an IPv4/IPv6 address or CIDR.', 'ipAllowlist');
  return value;
}

export function parseIpList(raw) {
  if (raw === undefined || raw === null) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(/[\n,]/);
  return items.map((s) => String(s).trim()).filter(Boolean).map(validateIpRule).slice(0, 50);
}

export function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    num = (num << 8) + n;
  }
  return num >>> 0;
}

export function ipv6ToBigInt(ip) {
  const clean = ip.split('%')[0];
  const [head, tail] = clean.split('::');
  const headParts = head ? head.split(':').filter(Boolean) : [];
  const tailParts = tail !== undefined ? (tail ? tail.split(':').filter(Boolean) : []) : null;
  if (tailParts === null && headParts.length !== 8) return null;
  const expand = (parts) => {
    const out = [];
    for (const p of parts) {
      if (p.includes('.')) {
        const v4 = ipv4ToInt(p);
        if (v4 === null) return null;
        out.push((v4 >>> 16).toString(16), (v4 & 0xffff).toString(16));
      } else {
        out.push(p);
      }
    }
    return out;
  };
  const a = expand(headParts);
  const b = tailParts ? expand(tailParts) : [];
  if (!a || !b) return null;
  const missing = 8 - a.length - b.length;
  if (missing < 0) return null;
  const full = [...a, ...Array(missing).fill('0'), ...b];
  if (full.length !== 8) return null;
  let value = 0n;
  for (const part of full) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    value = (value << 16n) | BigInt(parseInt(part, 16));
  }
  return value;
}

export function ipMatchesRule(clientIp, rule) {
  const ip = String(clientIp || '').replace(/^::ffff:/, '');
  if (!ip || !rule) return false;
  if (!rule.includes('/')) return ip.toLowerCase() === String(rule).toLowerCase();
  const [base, prefixRaw] = rule.split('/');
  const prefix = Number(prefixRaw);
  if (base.includes(':')) {
    const a = ipv6ToBigInt(ip);
    const b = ipv6ToBigInt(base);
    if (a === null || b === null) return false;
    const shift = BigInt(128 - prefix);
    return a >> shift === b >> shift;
  }
  const a = ipv4ToInt(ip);
  const b = ipv4ToInt(base);
  if (a === null || b === null) return false;
  if (prefix === 0) return true;
  const mask = (~0 << (32 - prefix)) >>> 0;
  return (a & mask) === (b & mask);
}

export function ipAllowed(clientIp, allowlist) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return true;
  return allowlist.some((rule) => ipMatchesRule(clientIp, rule));
}
