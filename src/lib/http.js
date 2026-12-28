import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const STOP = Symbol('stop');

/** Tiny path router: segments, ":param" captures and a trailing "*" wildcard. */
export function createRouter() {
  const routes = [];
  const add = (method) => (pattern, ...handlers) => {
    routes.push({ method, segments: pattern.split('/').filter(Boolean), handlers });
  };
  return {
    get: add('GET'),
    post: add('POST'),
    put: add('PUT'),
    patch: add('PATCH'),
    delete: add('DELETE'),
    match(method, pathname) {
      const parts = pathname.split('/').filter(Boolean);
      // HEAD is GET without a body: same route, same status and headers.
      const wanted = method === 'HEAD' ? 'GET' : method;
      for (const route of routes) {
        if (route.method !== wanted) continue;
        const params = {};
        let ok = true;
        for (let i = 0; i < route.segments.length; i += 1) {
          const seg = route.segments[i];
          const part = parts[i];
          if (seg === '*') {
            params.rest = parts.slice(i).join('/');
            return { route, params };
          }
          if (part === undefined) {
            ok = false;
            break;
          }
          if (seg.startsWith(':')) {
            try {
              params[seg.slice(1)] = decodeURIComponent(part);
            } catch {
              ok = false;
              break;
            }
          } else if (seg !== part) {
            ok = false;
            break;
          }
        }
        if (ok && parts.length === route.segments.length) return { route, params };
      }
      return null;
    },
  };
}

const BODY_LIMIT = 64 * 1024;

export async function readBody(req) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!['post', 'put', 'patch', 'delete'].includes(String(req.method).toLowerCase())) return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) {
      const err = new Error('Request body too large');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  if (type === 'application/json') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      const err = new Error('Malformed JSON body');
      err.status = 400;
      throw err;
    }
  }
  if (type === 'application/x-www-form-urlencoded') {
    const out = {};
    for (const [key, value] of new URLSearchParams(raw)) out[key] = value;
    return out;
  }
  const err = new Error('Unsupported content type');
  err.status = 415;
  throw err;
}

export function parseCookies(header) {
  const cookies = {};
  if (!header || typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (!key) continue;
    const rawValue = part.slice(eq + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

export function serializeCookie(name, value, { maxAge, secure, httpOnly = true, sameSite = 'Strict', path: cookiePath = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${cookiePath}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.floor(maxAge)}`);
  return parts.join('; ');
}

export function clientIp(req, trustProxy = 0) {
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  if (!trustProxy) return remote;
  const header = String(req.headers['x-forwarded-for'] || '');
  if (!header) return remote;
  const chain = header.split(',').map((s) => s.trim().replace(/^::ffff:/, '')).filter(Boolean);
  if (typeof trustProxy === 'number') {
    const idx = chain.length - trustProxy;
    if (idx >= 0 && idx < chain.length) return chain[idx];
    return remote;
  }
  return chain[0] || remote;
}

export function applySecurityHeaders(res, { nonce, isProduction, csp = true } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (csp) {
    const scriptSrc = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'none'",
        `script-src ${scriptSrc}`,
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "form-action 'self'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "object-src 'none'",
      ].join('; ')
    );
  }
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(res.__head ? undefined : body);
}

export function sendHtml(res, status, markup) {
  const body = Buffer.from(markup, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(res.__head ? undefined : body);
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(res.__head ? undefined : body);
}

export function redirect(res, location, status = 303) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
}

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** Static file server restricted to one directory, with traversal protection. */
export function serveStatic(rootDir, urlPath, res, { cacheSeconds = 3600 } = {}) {
  const relative = decodeURIComponent(urlPath).replace(/^\/+/, '');
  if (relative.includes('\0')) return false;
  const resolved = path.resolve(rootDir, relative);
  if (!resolved.startsWith(rootDir + path.sep)) return false;
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const etag = `"${crypto.createHash('sha1').update(`${stat.size}-${stat.mtimeMs}`).digest('hex').slice(0, 16)}"`;
  const type = MIME[path.extname(resolved).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    ETag: etag,
    'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(resolved).pipe(res);
  return true;
}

export function nonce() {
  return crypto.randomBytes(16).toString('base64');
}
