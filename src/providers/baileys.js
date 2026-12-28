import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newId } from '../lib/crypto.js';

/**
 * Optional Baileys adapter: links WhatsApp Web sessions and sends messages through them.
 *
 * Baileys is an UNOFFICIAL WhatsApp Web client. Using it violates WhatsApp's Terms of
 * Service and can get the linked number banned, permanently. Link a spare number only.
 *
 * Design choices that differ from a naive bridge:
 *  - one socket per linked number, each with its own auth directory (0600)
 *  - every send goes through one FIFO queue with human-like jitter
 *  - per-number hourly and daily caps, plus cooldown on failure
 *  - QR pairing in the dashboard, with a pairing-code fallback
 *  - ban / logout is detected and the sender is parked instead of retried
 */
export function createBaileysProvider({ config, db, settings, log = console, alert = () => {} }) {
  const authRoot = path.join(config.dataDir, 'baileys');
  const sockets = new Map(); // senderId -> runtime
  const MAX_SENDERS = 5;

  fs.mkdirSync(authRoot, { recursive: true, mode: 0o700 });

  const silentLogger = {
    level: 'silent',
    child() {
      return silentLogger;
    },
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {},
    fatal() {},
  };

  let lib = null;
  async function loadLib() {
    if (lib) return lib;
    const mod = await import('@whiskeysockets/baileys');
    lib = mod.default ? mod : mod;
    return lib;
  }

  function senderDir(id) {
    return path.join(authRoot, id);
  }

  function hasSession(id) {
    return fs.existsSync(path.join(senderDir(id), 'creds.json'));
  }

  function nowKeys() {
    const now = new Date();
    return { hour: now.toISOString().slice(0, 13), day: now.toISOString().slice(0, 10) };
  }

  function normaliseCounters(sender) {
    const { hour, day } = nowKeys();
    if (!sender.counters) sender.counters = {};
    if (sender.counters.hourKey !== hour) {
      sender.counters.hourKey = hour;
      sender.counters.hourCount = 0;
    }
    if (sender.counters.dayKey !== day) {
      sender.counters.dayKey = day;
      sender.counters.dayCount = 0;
    }
  }

  function listSenders() {
    for (const sender of db.data.senders) normaliseCounters(sender);
    return db.data.senders;
  }

  function getSender(id) {
    return db.data.senders.find((s) => s.id === id) || null;
  }

  function runtime(id) {
    let rt = sockets.get(id);
    if (!rt) {
      rt = { sock: null, status: 'idle', qr: null, qrAt: 0, retries: 0, gen: 0, stopped: false };
      sockets.set(id, rt);
    }
    return rt;
  }

  function setStatus(sender, status, detail = '') {
    db.mutate(() => {
      sender.status = status;
      sender.lastError = detail || null;
      if (status === 'connected') sender.connectedAt = new Date().toISOString();
    });
  }

  function isBanError(code, message = '') {
    if (code === 403 || code === 401) return true;
    return /banned|blocked|logged out|forbidden/i.test(message);
  }

  async function start(id, { fresh = false } = {}) {
    const sender = getSender(id);
    if (!sender) throw Object.assign(new Error('Sender not found'), { status: 404 });
    const rt = runtime(id);
    rt.stopped = false;
    rt.gen += 1;
    const gen = rt.gen;

    if (rt.sock) {
      try {
        rt.sock.ev.removeAllListeners('connection.update');
        rt.sock.end(undefined);
      } catch {
        /* already closed */
      }
      rt.sock = null;
    }

    const baileys = await loadLib();
    const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = baileys;
    const makeSocket = baileys.default;

    if (fresh) {
      fs.rmSync(senderDir(id), { recursive: true, force: true });
    }
    fs.mkdirSync(senderDir(id), { recursive: true, mode: 0o700 });
    const { state, saveCreds } = await useMultiFileAuthState(senderDir(id));
    const version = await fetchLatestBaileysVersion()
      .then((r) => r.version)
      .catch(() => undefined);

    setStatus(sender, 'connecting');
    const sock = makeSocket({
      ...(version ? { version } : {}),
      auth: state,
      logger: silentLogger,
      printQRInTerminal: false,
      browser: ['KodeGate', 'Chrome', '1.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });
    rt.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (rt.gen !== gen) return;
      const { connection, lastDisconnect, qr, isNewLogin, isOnline } = update;
      if (process.env.KODEGATE_DEBUG) {
        log.info(
          `[kodegate:baileys] update sender=${id} connection=${connection || '-'} qr=${qr ? 'yes' : 'no'} isNewLogin=${Boolean(isNewLogin)} isOnline=${Boolean(isOnline)} code=${lastDisconnect?.error?.output?.statusCode ?? '-'} msg=${lastDisconnect?.error?.message || '-'}`
        );
      }
      if (qr) {
        rt.qr = qr;
        rt.qrAt = Date.now();
        setStatus(sender, 'qr');
      }
      if (connection === 'open') {
        rt.qr = null;
        rt.qrAt = 0;
        rt.retries = 0;
        const jid = sock.user?.id || '';
        db.mutate(() => {
          sender.jid = jid || sender.jid;
          sender.phone = jid ? jid.split('@')[0].split(':')[0] : sender.phone;
          sender.status = 'connected';
          sender.lastError = null;
          sender.connectedAt = new Date().toISOString();
        });
        log.info(`[kodegate:baileys] sender ${id} connected`);
      }
      if (connection === 'close') {
        rt.qr = null;
        const code = lastDisconnect?.error?.output?.statusCode;
        const message = lastDisconnect?.error?.message || '';
        const loggedOut = code === DisconnectReason?.loggedOut || isBanError(code, message);
        if (rt.stopped) return;
        if (loggedOut) {
          setStatus(sender, 'logged_out', message || 'Session ended. Link the number again.');
          alert('sender.disconnected', {
            senderId: sender.id,
            label: sender.label,
            phone: sender.phone || null,
            reason: 'logged_out',
            detail: message || 'Session ended. Link the number again.',
            at: new Date().toISOString(),
          });
          return;
        }
        if (rt.retries >= 3) {
          setStatus(sender, 'error', message || 'Reconnect failed');
          alert('sender.disconnected', {
            senderId: sender.id,
            label: sender.label,
            phone: sender.phone || null,
            reason: 'reconnect_failed',
            detail: message || 'Reconnect failed after 3 attempts.',
            at: new Date().toISOString(),
          });
          return;
        }
        rt.retries += 1;
        setStatus(sender, 'connecting', `reconnecting (${rt.retries}/3)`);
        setTimeout(() => {
          if (!rt.stopped && rt.gen === gen) start(id).catch((err) => log.error(`[kodegate:baileys] restart failed: ${err.message}`));
        }, 2000 * rt.retries);
      }
    });

    return sender;
  }

  async function stop(id, { logout = false } = {}) {
    const rt = runtime(id);
    rt.stopped = true;
    rt.gen += 1;
    if (rt.sock) {
      try {
        if (logout) await rt.sock.logout();
        else rt.sock.end(undefined);
      } catch {
        /* ignore */
      }
      rt.sock = null;
    }
    rt.qr = null;
    rt.status = 'idle';
  }

  async function createSender({ label = 'WhatsApp number' } = {}) {
    if (db.data.senders.length >= MAX_SENDERS) {
      throw Object.assign(new Error(`At most ${MAX_SENDERS} linked numbers are allowed`), { status: 400 });
    }
    const sender = {
      id: newId('wa'),
      label: String(label).slice(0, 40) || 'WhatsApp number',
      phone: null,
      jid: null,
      status: 'connecting',
      paused: false,
      createdAt: new Date().toISOString(),
      connectedAt: null,
      lastUsedAt: null,
      lastError: null,
      counters: { hourKey: '', hourCount: 0, dayKey: '', dayCount: 0 },
    };
    db.mutate((data) => {
      data.senders.push(sender);
    });
    await start(sender.id);
    return sender;
  }

  /** Repair: forget the saved session and start a fresh pairing on the same sender. */
  async function repairSender(id) {
    const sender = getSender(id);
    if (!sender) throw Object.assign(new Error('Sender not found'), { status: 404 });
    await stop(id, { logout: false }).catch(() => {});
    try {
      fs.rmSync(senderDir(id), { recursive: true, force: true });
    } catch {
      /* nothing saved */
    }
    db.mutate(() => {
      sender.status = 'connecting';
      sender.lastError = null;
      sender.phone = null;
      sender.jid = null;
      sender.bannedAt = null;
      sender.cooldownUntil = null;
      sender.paused = false;
    });
    await start(id, { fresh: true });
    return sender;
  }

  async function removeSender(id) {
    const sender = getSender(id);
    if (!sender) throw Object.assign(new Error('Sender not found'), { status: 404 });
    await stop(id, { logout: true });
    fs.rmSync(senderDir(id), { recursive: true, force: true });
    db.mutate((data) => {
      data.senders = data.senders.filter((s) => s.id !== id);
    });
    sockets.delete(id);
    return true;
  }

  async function renameSender(id, label) {
    const sender = getSender(id);
    if (!sender) throw Object.assign(new Error('Sender not found'), { status: 404 });
    const clean = String(label || '').trim().slice(0, 40);
    if (clean.length < 2) throw Object.assign(new Error('Give the number a name of at least 2 characters'), { status: 400 });
    db.mutate(() => {
      sender.label = clean;
    });
    return sender;
  }

  async function setPaused(id, paused) {
    const sender = getSender(id);
    if (!sender) throw Object.assign(new Error('Sender not found'), { status: 404 });
    db.mutate(() => {
      sender.paused = Boolean(paused);
    });
    return sender;
  }

  async function requestPairingCode(id, phone) {
    const rt = runtime(id);
    if (!rt.sock) throw Object.assign(new Error('Sender is not running'), { status: 409 });
    if (!phone || String(phone).replace(/\D/g, '').length < 8) {
      throw Object.assign(new Error('A phone number with country code is required'), { status: 400 });
    }
    const code = await rt.sock.requestPairingCode(String(phone).replace(/\D/g, ''));
    return { code: code ? code.match(/.{1,4}/g).join('-') : null };
  }

  function qrFor(id) {
    const rt = runtime(id);
    if (!rt.qr) return null;
    if (Date.now() - rt.qrAt > 60_000) return null;
    return rt.qr;
  }

  function cooldownLeft(sender) {
    if (!sender.cooldownUntil) return 0;
    return Math.max(0, Date.parse(sender.cooldownUntil) - Date.now());
  }

  function readySenders() {
    const cfg = settings.get();
    return listSenders().filter(
      (s) =>
        s.status === 'connected' &&
        !s.paused &&
        cooldownLeft(s) === 0 &&
        (s.counters.hourCount || 0) < cfg.maxPerHour &&
        (s.counters.dayCount || 0) < cfg.dailyCap
    );
  }

  function pickCandidates({ senderId, mode } = {}) {
    const ready = readySenders();
    if (senderId) {
      const pinned = listSenders().find((s) => s.id === senderId);
      if (!pinned) {
        throw Object.assign(new Error('The number this app sends from is no longer linked.'), { status: 503, code: 'sender_missing' });
      }
      const usable = ready.find((s) => s.id === senderId);
      if (!usable) {
        const why = pinned.paused
          ? 'it is paused'
          : pinned.status !== 'connected'
            ? `it is ${pinned.status}`
            : cooldownLeft(pinned) > 0
              ? `it is cooling down for ${Math.ceil(cooldownLeft(pinned) / 1000)}s`
              : 'it hit its hourly or daily cap';
        throw Object.assign(new Error(`This app sends from ${pinned.label}, but ${why}.`), { status: 503, code: 'sender_unavailable' });
      }
      return [usable];
    }
    if (mode === 'random') {
      const shuffled = [...ready];
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = crypto.randomInt(0, i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      return shuffled;
    }
    return ready.sort((a, b) => String(a.lastUsedAt || '').localeCompare(String(b.lastUsedAt || '')));
  }

  /** Marks a sender as banned and drops its saved session so it cannot be reused. */
  function markBanned(sender, reason) {
    db.mutate(() => {
      sender.status = 'banned';
      sender.lastError = reason;
      sender.bannedAt = new Date().toISOString();
    });
    try {
      fs.rmSync(senderDir(sender.id), { recursive: true, force: true });
    } catch {
      /* already gone */
    }
    log.warn?.(`[kodegate:baileys] sender ${sender.id} banned: ${reason}`);
    alert('sender.banned', { senderId: sender.id, label: sender.label, phone: sender.phone || null, reason, at: new Date().toISOString() });
  }

  function markCooldown(sender, reason, minutes = 5) {
    db.mutate(() => {
      sender.status = 'cooldown';
      sender.lastError = reason;
      sender.cooldownUntil = new Date(Date.now() + minutes * 60_000).toISOString();
    });
  }

  async function deliver({ to, text, senderId, mode }) {
    const candidates = pickCandidates({ senderId, mode });
    if (candidates.length === 0) {
      const err = new Error('No linked WhatsApp number is available right now.');
      err.status = 503;
      err.code = 'no_sender';
      throw err;
    }
    const jid = `${to}@s.whatsapp.net`;
    let lastError = null;
    for (const sender of candidates) {
      const rt = runtime(sender.id);
      if (!rt.sock) continue;
      try {
        if (typeof rt.sock.onWhatsApp === 'function') {
          const check = await rt.sock.onWhatsApp(jid);
          const match = Array.isArray(check) ? check[0] : null;
          if (match && match.exists === false) {
            const err = new Error('That number is not on WhatsApp.');
            err.status = 400;
            err.recipientError = true;
            throw err;
          }
        }
        try {
          await rt.sock.sendPresenceUpdate('composing', jid);
          await sleep(randomBetween(800, 2200));
          await rt.sock.sendPresenceUpdate('paused', jid);
        } catch {
          /* presence is cosmetic */
        }
        const sent = await rt.sock.sendMessage(jid, { text });
        db.mutate(() => {
          normaliseCounters(sender);
          sender.counters.hourCount += 1;
          sender.counters.dayCount += 1;
          sender.lastUsedAt = new Date().toISOString();
          sender.status = 'connected';
        });
        return { id: sent?.key?.id || null, channel: 'whatsapp', senderId: sender.id, senderLabel: sender.label };
      } catch (err) {
        if (err.recipientError) throw err;
        const code = err?.output?.statusCode;
        if (isBanError(code, err?.message || '')) {
          markBanned(sender, `WhatsApp restricted this session (${code || 'ban'}).`);
        } else if (code !== 428) {
          markCooldown(sender, err.message || 'send failed', 5);
        }
        lastError = err;
        if (isBanError(code, err?.message || '')) {
          setStatus(sender, 'logged_out', 'Number restricted or logged out');
          await stop(sender.id);
        } else {
          db.mutate(() => {
            sender.lastError = String(err.message || 'send failed').slice(0, 200);
          });
        }
      }
    }
    const err = new Error(lastError?.message || 'All linked numbers failed to deliver.');
    err.status = 502;
    throw err;
  }

  let chain = Promise.resolve();

  async function send(payload) {
    const cfg = settings.get();
    const run = chain.then(async () => {
      const jitter = randomBetween(cfg.minDelayMs, cfg.maxDelayMs);
      await sleep(jitter);
      return deliver(payload);
    });
    chain = run.catch(() => {});
    return run;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function randomBetween(min, max) {
    if (max <= min) return min;
    return min + crypto.randomInt(0, max - min + 1);
  }

  async function init() {
    for (const sender of db.data.senders) {
      if (hasSession(sender.id) && !sender.paused) {
        start(sender.id).catch((err) => log.error(`[kodegate:baileys] could not start ${sender.id}: ${err.message}`));
      }
    }
  }

  function status() {
    const senders = listSenders();
    const connected = senders.filter((s) => s.status === 'connected').length;
    return {
      name: 'baileys',
      ready: connected > 0,
      rotationMode: 'lru',
      detail:
        senders.length === 0
          ? 'no number linked yet - open WhatsApp in the dashboard to scan the QR'
          : `${connected}/${senders.length} linked number(s) online`,
      senders: senders.map((s) => ({
        id: s.id,
        label: s.label,
        phone: s.phone,
        status: s.status,
        paused: s.paused,
        hasQr: Boolean(qrFor(s.id)),
        connectedAt: s.connectedAt,
        lastError: s.lastError,
        counters: s.counters,
        cooldownUntil: s.cooldownUntil || null,
        cooldownLeftSeconds: cooldownLeft(s),
        banned: s.status === 'banned',
        maxPerHour: settings.get().maxPerHour,
        dailyCap: settings.get().dailyCap,
      })),
    };
  }

  async function stopAll() {
    for (const sender of db.data.senders) {
      await stop(sender.id).catch(() => {});
    }
  }

  return {
    name: 'baileys',
    channel: 'whatsapp',
    stopAll,
    send,
    status,
    init,
    ready: async () => readySenders().length > 0,
    listSenders,
    getSender,
    createSender,
    removeSender,
    setPaused,
    requestPairingCode,
    repairSender,
    renameSender,
    pickCandidates,
    qrFor,
    start,
    stop,
  };
}
