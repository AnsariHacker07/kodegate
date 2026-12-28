export function createUsage({ db }) {
  const hourKey = (d = new Date()) => `h:${d.toISOString().slice(0, 13)}`;
  const dayKey = (d = new Date()) => `d:${d.toISOString().slice(0, 10)}`;

  function bucket(appId) {
    if (!db.data.usage[appId]) db.data.usage[appId] = {};
    return db.data.usage[appId];
  }

  function increment(appId, field, amount = 1) {
    const b = bucket(appId);
    for (const key of [hourKey(), dayKey()]) {
      if (!b[key]) b[key] = { sent: 0, verified: 0, failed: 0 };
      b[key][field] = (b[key][field] || 0) + amount;
    }
  }

  function current(appId) {
    const b = db.data.usage[appId] || {};
    const hour = b[hourKey()] || { sent: 0, verified: 0, failed: 0 };
    const day = b[dayKey()] || { sent: 0, verified: 0, failed: 0 };
    return { hour, day };
  }

  function series(appId, days = 14) {
    const b = db.data.usage[appId] || {};
    const out = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const date = new Date(Date.now() - i * 24 * 3600 * 1000);
      const key = `d:${date.toISOString().slice(0, 10)}`;
      const rec = b[key] || { sent: 0, verified: 0, failed: 0 };
      out.push({ date: date.toISOString().slice(0, 10), ...rec });
    }
    return out;
  }

  function totals(appId) {
    const b = db.data.usage[appId] || {};
    const total = { sent: 0, verified: 0, failed: 0 };
    for (const [key, rec] of Object.entries(b)) {
      if (!key.startsWith('d:')) continue;
      total.sent += rec.sent || 0;
      total.verified += rec.verified || 0;
      total.failed += rec.failed || 0;
    }
    return total;
  }

  /** Daily counter per phone hash, used for the per-phone daily cap. */
  function phoneCount(phoneHash) {
    const rec = db.data.phoneUsage[phoneHash];
    const today = new Date().toISOString().slice(0, 10);
    if (!rec || rec.day !== today) return 0;
    return rec.count;
  }

  function bumpPhone(phoneHash) {
    const today = new Date().toISOString().slice(0, 10);
    const rec = db.data.phoneUsage[phoneHash];
    if (!rec || rec.day !== today) db.data.phoneUsage[phoneHash] = { day: today, count: 1 };
    else rec.count += 1;
    if (Object.keys(db.data.phoneUsage).length > 20000) {
      for (const [key, value] of Object.entries(db.data.phoneUsage)) {
        if (value.day !== today) delete db.data.phoneUsage[key];
      }
    }
  }

  return { increment, current, series, totals, phoneCount, bumpPhone, hourKey, dayKey };
}
