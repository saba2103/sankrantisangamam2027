// Vercel serverless backend. Storage: Upstash Redis (free), added from
// Vercel > Storage > Upstash for Redis, which sets KV_REST_API_URL / KV_REST_API_TOKEN.
// Environment variables (Vercel > Settings > Environment Variables):
//   ADMIN_KEY, SCANNER_KEY  PINs for the desk and the scanner
//   SECRET                  long random text that signs coupons (never change after coupons go out)
//   MEAL_PRICE              rupees per meal (default 250)
//   TEEN_PRICE              rupees per meal for ages 11 to 18 (default 199)
//   MIN_CONTRIBUTION, MAX_MEALS, EVENT_CODE  optional
//   SMS_KEY                 long random text; the SMS forwarder posts to /api/pgl?sms=SMS_KEY
//   WA_TOKEN, WA_PHONE_ID, WA_VERIFY  WhatsApp Cloud API bot (optional, see README)
//   WA_CAPTION, MEAL_DETAIL optional text for the WhatsApp reply
const crypto = require('crypto');
const { pglCore } = require('../backend/core.js');
const { generateVapidKeys, broadcastPush, subIdFor } = require('../backend/webpush.js');
const { fetchRegistrations } = require('../backend/registrations.js');

// The Vercel integration may add a prefix (e.g. STORAGE_KV_REST_API_URL), so match by suffix.
const envEnding = (...ends) => { const k = Object.keys(process.env).find(k => ends.some(e => k === e || k.endsWith('_' + e)) && !/READ_ONLY/.test(k)); return k ? process.env[k] : ''; };
const URL_ = envEnding('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL');
const TOKEN = envEnding('KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN');
const P = process.env.REDIS_PREFIX || 'pgl';

async function redis(cmds) {
  const r = await fetch(URL_ + '/pipeline', { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('storage ' + r.status);
  const out = await r.json();
  out.forEach(x => { if (x.error) throw new Error('storage: ' + x.error); });
  return out.map(x => x.result);
}

// Loads everything (an event has a few hundred bookings), lets core.js work on it
// in memory, then writes back only what changed.
async function snapshot() {
  const [h, l, nt, tplRaw, instRaw, vapidRaw, subsRaw, accRaw] = await redis([
    ['HGETALL', P + ':orders'],
    ['LRANGE', P + ':log', '0', '-1'],
    ['GET', P + ':nextTokenNo'],
    ['GET', P + ':templates'],
    ['GET', P + ':dashInstalls'],
    ['GET', P + ':vapid'],
    ['GET', P + ':pushSubs'],
    ['GET', P + ':accounts']
  ]);
  const orders = [];
  for (let i = 0; i < (h || []).length; i += 2) orders.push(JSON.parse(h[i + 1]));
  orders.sort((a, b) => a.createdAt < b.createdAt ? -1 : 1);
  let nextTokenNo = parseInt(nt, 10);
  if (!(nextTokenNo >= 1)) {
    const maxExisting = orders.reduce((m, o) => {
      const v = /^\d+$/.test(String(o.tokenNo || '')) ? parseInt(o.tokenNo, 10) : 0;
      return v > m ? v : m;
    }, 0);
    nextTokenNo = maxExisting + 1;
  }
  let templates = {}, dashInstalls = {}, vapid = null, pushSubs = {}, accounts = {};
  if (tplRaw) { try { templates = JSON.parse(tplRaw) || {}; } catch (e) { templates = {}; } }
  if (instRaw) { try { dashInstalls = JSON.parse(instRaw) || {}; } catch (e) { dashInstalls = {}; } }
  if (vapidRaw) { try { vapid = JSON.parse(vapidRaw) || null; } catch (e) { vapid = null; } }
  if (subsRaw) { try { pushSubs = JSON.parse(subsRaw) || {}; } catch (e) { pushSubs = {}; } }
  if (accRaw) { try { accounts = JSON.parse(accRaw) || {}; } catch (e) { accounts = {}; } }
  return {
    orders, log: (l || []).map(s => JSON.parse(s)),
    nextTokenNo, nextTokenDirty: false,
    templates, templatesDirty: false,
    dashInstalls, dashInstallsDirty: false,
    vapid, vapidDirty: false,
    pushSubs, pushSubsDirty: false,
    accounts, accountsDirty: false,
    dirty: new Set(), deleted: new Set(), logPurged: false, newLog: []
  };
}

async function lock() {
  for (let i = 0; i < 40; i++) {
    const [ok] = await redis([['SET', P + ':lock', '1', 'NX', 'PX', '8000']]);
    if (ok === 'OK') return;
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('busy, try again');
}
const unlock = () => redis([['DEL', P + ':lock']]);

const WRITES = new Set([
  'createOrder', 'adminSetStatus', 'adminUpdateOrder', 'adminDeleteOrder', 'adminSetNextToken', 'adminSetTemplates',
  'adminSetCollectionHolders', 'adminSavePerson', 'adminDeletePerson', 'adminSaveExpense', 'adminDeleteExpense', 'adminSaveTransfer', 'adminDeleteTransfer',
  'dashboardAppPing', 'dashboardPushConfig', 'dashboardPushSubscribe', 'dashboardPushUnsubscribe', 'dashboardPushTest',
  'redeem', 'ingestCredit', 'markWhatsApp', 'claimUtr', 'touchPay', 'updatePhone', 'adminLogWhatsApp', 'adminMarkAllThanksSent', 'saidPaid'
]);
const num = (k, d) => process.env[k] ? Number(process.env[k]) : d;

module.exports = async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  const send = o => res.status(200).json(o);
  const q = req.query || {};
  if (req.method === 'GET' && q.stats) return serveStats(req, res).catch(e => send({ ok: false, code: 'server', error: e.message }));
  if (req.method === 'GET' && q.registrations) return fetchRegistrations({ fresh: q.fresh === '1' }).then(send).catch(e => send({ ok: false, code: 'server', error: e.message }));
  if (!URL_ || !TOKEN) {
    const seen = Object.keys(process.env).filter(k => /REDIS|KV|UPSTASH/.test(k)); // names only, never values
    return send({ ok: false, error: 'Storage is not connected yet. In Vercel, add Storage > Upstash for Redis to this project and redeploy.' + (seen.length ? ' Storage variables found: ' + seen.join(', ') : ' No storage variables found in this deployment.') });
  }
  if (!process.env.SECRET || !process.env.ADMIN_KEY || !process.env.SCANNER_KEY) return send({ ok: false, error: 'Set SECRET, ADMIN_KEY and SCANNER_KEY in Vercel environment variables, then redeploy.' });
  // WhatsApp webhook verification (Meta calls this once when you save the webhook)
  if (req.method === 'GET' && q['hub.mode'] === 'subscribe') {
    return q['hub.verify_token'] && q['hub.verify_token'] === process.env.WA_VERIFY ? res.status(200).send(String(q['hub.challenge'])) : res.status(403).send('no');
  }
  if (req.method === 'GET' && q.img) return serveImage(req, res).catch(() => res.status(500).send('error'));
  if (req.method === 'GET' && q.t) return ticketLinkPage(req, res).catch(() => res.status(500).send('error'));
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = q.sms ? { text: body } : null; } }
  if (req.method === 'GET') body = { action: 'config' };
  if (!body || typeof body !== 'object') return send({ ok: false, error: 'Bad request' });

  try {
    if (body.object === 'whatsapp_business_account') {
      if (process.env.WA_TOKEN && process.env.WA_PHONE_ID) await whatsappIncoming(req, body);
      return send({ ok: true });
    }
    // SMS forwarder app: POST /api/pgl?sms=SMS_KEY with its default {"from":..,"text":..}
    if (q.sms) body = { action: 'ingestCredit', key: String(q.sms), from: body.from, text: body.text || body.message || body.body };
    if (body.action === 'saveTicketImage') return send(await saveTicketImage(body));
    if (body.action === 'config') { const out = await run(body); out.whatsapp = !!(process.env.WA_TOKEN && process.env.WA_PHONE_ID); return send(out); }
    send(await run(body));
  } catch (e) {
    send({ ok: false, code: 'server', error: 'Server error: ' + e.message });
  }
};

// Runs one core.js action against Redis. internal=true allows server-only actions.
async function run(body, internal) {
  const write = WRITES.has(body.action);
  let locked = false;
  try {
    if (write) { await lock(); locked = true; }
    let db;
    if (body.action === 'config') {
      let templates = {};
      try { const [t] = await redis([['GET', P + ':templates']]); if (t) templates = JSON.parse(t) || {}; } catch (e) { }
      db = {
        orders: [], log: [], nextTokenNo: 1, nextTokenDirty: false,
        templates, templatesDirty: false, dashInstalls: {}, dashInstallsDirty: false,
        vapid: null, vapidDirty: false, pushSubs: {}, pushSubsDirty: false,
        accounts: {}, accountsDirty: false,
        dirty: new Set(), deleted: new Set(), logPurged: false, newLog: []
      };
    } else {
      db = await snapshot();
    }
    const pushQueue = [];
    const handle = pglCore({
      settings: {
        adminKey: process.env.ADMIN_KEY, scannerKey: process.env.SCANNER_KEY,
        dashboardKey: process.env.DASHBOARD_KEY || '',
        upiId: process.env.UPI_ID || '',
        mealPrice: num('MEAL_PRICE', 250), teenPrice: num('TEEN_PRICE', 199), minContribution: num('MIN_CONTRIBUTION', 100),
        maxMeals: num('MAX_MEALS', 12), eventCode: process.env.EVENT_CODE || 'PGL',
        smsKey: process.env.SMS_KEY || '', matchMinutes: num('MATCH_MINUTES', 30)
      },
      store: {
        listOrders: () => db.orders,
        getOrder: ref => db.orders.find(o => o.ref === ref) || null,
        insertOrder: o => { db.orders.push(o); db.dirty.add(o.ref); },
        updateOrder: (ref, patch) => { Object.assign(db.orders.find(o => o.ref === ref), patch); db.dirty.add(ref); },
        deleteOrder: ref => {
          db.orders = db.orders.filter(o => o.ref !== ref);
          db.dirty.delete(ref);
          db.deleted.add(ref);
          const before = db.log.length;
          db.log = db.log.filter(e => e.ref !== ref);
          if (db.log.length !== before) db.logPurged = true;
        },
        appendLog: e => { db.log.push(e); db.newLog.push(e); },
        listLog: ref => ref ? db.log.filter(e => e.ref === ref) : db.log,
        getNextTokenNo: () => db.nextTokenNo,
        setNextTokenNo: n => { db.nextTokenNo = Math.max(1, Math.floor(+n || 1)); db.nextTokenDirty = true; },
        getTemplates: () => db.templates,
        setTemplates: t => { db.templates = t || {}; db.templatesDirty = true; },
        getDashInstalls: () => db.dashInstalls,
        setDashInstalls: m => { db.dashInstalls = m || {}; db.dashInstallsDirty = true; },
        getPushSubs: () => db.pushSubs,
        setPushSubs: m => { db.pushSubs = m || {}; db.pushSubsDirty = true; },
        getAccounts: () => db.accounts,
        setAccounts: a => { db.accounts = a || {}; db.accountsDirty = true; }
      },
      ensureVapid: () => {
        if (!db.vapid || !db.vapid.publicKey || !db.vapid.privateKey) {
          db.vapid = generateVapidKeys();
          db.vapidDirty = true;
        }
        return db.vapid;
      },
      subIdFor,
      queuePush: job => pushQueue.push(job),
      buildId: String(process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || '').slice(0, 12),
      now: () => new Date().toISOString(),
      random: () => crypto.randomInt(1 << 30) / (1 << 30),
      hmac: m => crypto.createHmac('sha256', process.env.SECRET).update(m).digest('base64url'),
      withLock: fn => fn()
    });
    const out = handle(body, internal);
    const cmds = [];
    db.dirty.forEach(ref => cmds.push(['HSET', P + ':orders', ref, JSON.stringify(db.orders.find(o => o.ref === ref))]));
    db.deleted.forEach(ref => { cmds.push(['HDEL', P + ':orders', ref]); cmds.push(['DEL', P + ':img:' + ref, P + ':img2:' + ref]); });
    if (db.nextTokenDirty) cmds.push(['SET', P + ':nextTokenNo', String(db.nextTokenNo)]);
    if (db.templatesDirty) cmds.push(Object.keys(db.templates).length ? ['SET', P + ':templates', JSON.stringify(db.templates)] : ['DEL', P + ':templates']);
    if (db.dashInstallsDirty) cmds.push(Object.keys(db.dashInstalls).length ? ['SET', P + ':dashInstalls', JSON.stringify(db.dashInstalls)] : ['DEL', P + ':dashInstalls']);
    if (db.vapidDirty && db.vapid) cmds.push(['SET', P + ':vapid', JSON.stringify(db.vapid)]);
    if (db.pushSubsDirty) cmds.push(Object.keys(db.pushSubs).length ? ['SET', P + ':pushSubs', JSON.stringify(db.pushSubs)] : ['DEL', P + ':pushSubs']);
    if (db.accountsDirty) cmds.push(Object.keys(db.accounts).length ? ['SET', P + ':accounts', JSON.stringify(db.accounts)] : ['DEL', P + ':accounts']);
    if (db.logPurged) {
      cmds.push(['DEL', P + ':log']);
      if (db.log.length) cmds.push(['RPUSH', P + ':log', ...db.log.map(e => JSON.stringify(e))]);
    } else if (db.newLog.length) {
      cmds.push(['RPUSH', P + ':log', ...db.newLog.map(e => JSON.stringify(e))]);
    }
    if (cmds.length) await redis(cmds);
    if (pushQueue.length && db.vapid && db.vapid.publicKey && Object.keys(db.pushSubs || {}).length) {
      const pruned = new Set();
      for (const job of pushQueue) {
        const r = await broadcastPush(db.pushSubs, job.payload, db.vapid, job.onlySubId);
        (r.prunedIds || []).forEach(id => pruned.add(id));
      }
      if (pruned.size) {
        pruned.forEach(id => { delete db.pushSubs[id]; });
        await redis([Object.keys(db.pushSubs).length ? ['SET', P + ':pushSubs', JSON.stringify(db.pushSubs)] : ['DEL', P + ':pushSubs']]).catch(() => {});
      }
    }
    return out;
  } finally {
    if (locked) await unlock().catch(() => {});
  }
}

// ---------- ticket image (drawn on the resident's phone, kept for WhatsApp) ----------
async function saveTicketImage(body) {
  const r = await run({ action: 'getOrder', ref: body.ref, viewKey: body.viewKey });
  if (!r.ok) return r;
  if (r.order.status !== 'paid' || !r.order.meals) return { ok: false, error: 'Ticket not issued yet' };
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.img || ''));
  if (!m || m[2].length > 1500000) return { ok: false, error: 'Bad image' };
  await redis([['SET', P + ':img2:' + r.order.ref, m[1] + ':' + m[2], 'EX', String(60 * 864e2)]]);
  return { ok: true };
}
async function serveImage(req, res) {
  const r = await run({ action: 'getOrder', ref: req.query.img, viewKey: req.query.k });
  const [v] = r.ok ? await redis([['GET', P + ':img2:' + r.order.ref]]) : [null];
  if (!v) return res.status(404).send('Not found');
  const i = v.indexOf(':');
  res.setHeader('content-type', 'image/' + v.slice(0, i));
  res.status(200).send(Buffer.from(v.slice(i + 1), 'base64'));
}

// Short ticket link for WhatsApp: /t/REF-VIEWKEY (vercel.json rewrites it here).
// WhatsApp reads the og: tags and shows the ticket image as the link preview;
// a person opening it is sent on to their booking page.
async function ticketLinkPage(req, res) {
  const [ref, k] = String(req.query.t).toUpperCase().split('-');
  const r = await run({ action: 'getOrder', ref, viewKey: k });
  const base = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host);
  const page = `${base}/status?ref=${encodeURIComponent(ref)}&k=${encodeURIComponent(k)}`;
  const o = r.ok && r.order;
  const [img] = o ? await redis([['EXISTS', P + ':img2:' + o.ref]]) : [0];
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const title = o ? `Lunch ticket · ${o.name} · Flat ${o.door}` : 'Sankranti 2027';
  const desc = o ? `${o.meals} meal${o.meals > 1 ? 's' : ''}. Show the QR at the dining entry.` : '';
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.status(200).send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
${img ? `<meta property="og:image" content="${esc(`${base}/api/pgl?img=${ref}&k=${k}`)}"><meta property="og:image:width" content="1080"><meta property="og:image:height" content="1500">` : ''}
<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${esc(page)}"></head><body><a href="${esc(page)}">Open your ticket</a></body></html>`);
}

// ---------- WhatsApp bot (Cloud API) ----------
// The resident taps "Send to my WhatsApp" on their ticket page, which opens a chat
// with the committee number and a prefilled "TICKET K7M3-ABCD2345". Their message opens
// a 24-hour window, and the bot's reply in it is a free service message (1,000 a month free).
const WA_VER = process.env.WA_GRAPH_VERSION || 'v23.0';
async function waSend(to, msg) {
  const r = await fetch(`https://graph.facebook.com/${WA_VER}/${process.env.WA_PHONE_ID}/messages`, {
    method: 'POST', headers: { authorization: 'Bearer ' + process.env.WA_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, ...msg })
  });
  if (!r.ok) console.error('whatsapp send', r.status, await r.text());
  return r.ok;
}
const fill = (t, o) => t.replace(/\{(\w+)\}/g, (_, k) => ({ name: o.name, door: o.door, ref: o.ref, meals: o.meals + ' meal' + (o.meals > 1 ? 's' : ''), detail: process.env.MEAL_DETAIL || '' }[k] ?? ''));
const CAPTION = process.env.WA_CAPTION || 'Vanakkam {name}! 🌾\n\nHere is your Sankranti lunch ticket for Flat {door}: {meals}. {detail}\n\nShow this QR at the dining entry. Save the image in case the network is slow. Happy Pongal!';

async function whatsappIncoming(req, body) {
  const base = 'https://' + (req.headers['x-forwarded-host'] || req.headers.host);
  const msgs = [];
  (body.entry || []).forEach(e => (e.changes || []).forEach(c => ((c.value || {}).messages || []).forEach(m => msgs.push(m))));
  for (const m of msgs) {
    const text = String((m.text && m.text.body) || (m.button && m.button.text) || '').toUpperCase();
    const hit = /\b([2-9A-HJKMNP-Z]{4})\W+([2-9A-HJKMNP-Z]{8})\b/.exec(text);
    if (!hit) {
      await waSend(m.from, { type: 'text', text: { body: 'Vanakkam! 🌾 To get your lunch ticket here, open your booking page and tap "Send to my WhatsApp". Questions? Ask the payment desk on the community group.' } });
      continue;
    }
    const r = await run({ action: 'ticketFor', ref: hit[1], viewKey: hit[2] }, true);
    const o = r.ok && r.order;
    if (!o) { await waSend(m.from, { type: 'text', text: { body: "Sorry, we couldn't find that booking. Please tap the button on your booking page again." } }); continue; }
    if (o.status !== 'paid') { await waSend(m.from, { type: 'text', text: { body: `Your booking ${o.ref} is still waiting for payment confirmation. Once it's confirmed, tap the button on your booking page again.` } }); continue; }
    const page = `${base}/status?ref=${o.ref}&k=${hit[2]}`;
    const [img] = await redis([['EXISTS', P + ':img2:' + o.ref]]);
    const caption = fill(CAPTION, o);
    const ok = img
      ? await waSend(m.from, { type: 'image', image: { link: `${base}/api/pgl?img=${o.ref}&k=${hit[2]}`, caption } })
      : await waSend(m.from, { type: 'text', text: { body: caption + '\n\nYour ticket: ' + page, preview_url: true } });
    if (ok) await run({ action: 'markWhatsApp', ref: o.ref, to: m.from }, true);
  }
}

// ---------- Public visitor analytics (/stats -> GET /api/pgl?stats=1&range=7d) ----------
const VA_PROJECT_DEFAULT = 'prj_iG624VSV0nPs7EW3yHhGg586CS4P';
const VA_TEAM_DEFAULT = 'team_HPBTN3UV7CdOjvRiGxpGdGdL';
const VA_EXCLUDED_PATHS = new Set(['/stats', '/stats.html', '/admin', '/admin.html', '/scan', '/scan.html', '/dashboard', '/dashboard.html']);

async function vaRequest(path, params, token, teamId) {
  const call = async tid => {
    const u = new URL('https://api.vercel.com' + path);
    Object.entries({ ...params, ...(tid ? { teamId: tid } : {}) }).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    });
    return fetch(u, { headers: { authorization: 'Bearer ' + token, accept: 'application/json' } });
  };
  let r = await call(teamId);
  if ((r.status === 403 || r.status === 404) && teamId) r = await call('');
  const txt = await r.text();
  let body = null;
  try { body = txt ? JSON.parse(txt) : null; } catch (e) { }
  if (!r.ok) {
    const msg = (body && body.error && body.error.message) || ('Vercel Analytics API error (' + r.status + ')');
    const err = new Error(msg); err.status = r.status; throw err;
  }
  return body;
}

function vaRows(report, dim) {
  const skip = new Set(['pageviews', 'visitors', 'timestamp']);
  const out = [];
  for (const row of (report && Array.isArray(report.data) ? report.data : [])) {
    let val = row[dim];
    if (val === undefined) {
      const k = Object.keys(row).find(x => !skip.has(x));
      val = k ? row[k] : '';
    }
    const key = String(val == null ? '' : val);
    if (dim === 'requestPath' && VA_EXCLUDED_PATHS.has(key)) continue;
    out.push({ key, visitors: +row.visitors || 0, pageviews: +row.pageviews || 0 });
  }
  return out.sort((a, b) => (a.key === 'Others') - (b.key === 'Others') || b.visitors - a.visitors || b.pageviews - a.pageviews);
}

async function serveStats(req, res) {
  const q = req.query || {};
  if (process.env.STATS_KEY && q.k !== process.env.STATS_KEY) {
    return res.status(200).json({ ok: false, code: 'auth', error: 'Invalid stats link key.' });
  }
  const token = process.env.VERCEL_TOKEN || process.env.VERCEL_ANALYTICS_TOKEN || '';
  if (!token) {
    return res.status(200).json({
      ok: false, code: 'setup',
      error: 'Add VERCEL_TOKEN in Vercel → Settings → Environment Variables, then redeploy to show live analytics.'
    });
  }
  const range = ['24h', '7d', '30d'].includes(q.range) ? q.range : '7d';
  const cacheKey = P + ':stats:v3:' + range;
  if (URL_ && TOKEN && !q.fresh) {
    try {
      const [cached] = await redis([['GET', cacheKey]]);
      if (cached) {
        res.setHeader('cache-control', 'no-store');
        return res.status(200).json(JSON.parse(cached));
      }
    } catch (e) { }
  }

  const projectId = process.env.VERCEL_PROJECT_ID || VA_PROJECT_DEFAULT;
  const teamId = process.env.VERCEL_TEAM_ID || process.env.VERCEL_ORG_ID || VA_TEAM_DEFAULT;
  const now = new Date();
  let since, by, bucketCount, stepMs, bucketKey;
  if (range === '24h') {
    by = 'hour';
    bucketCount = 24;
    stepMs = 3600000;
    const endHour = Math.floor(now.getTime() / stepMs) * stepMs;
    since = new Date(endHour - 23 * stepMs);
    bucketKey = ts => new Date(ts).toISOString().slice(0, 13) + ':00:00.000Z';
  } else {
    by = 'day';
    bucketCount = range === '30d' ? 30 : 7;
    stepMs = 86400000;
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    since = new Date(todayUtc - (bucketCount - 1) * stepMs);
    bucketKey = ts => new Date(ts).toISOString().slice(0, 10);
  }

  const base = { projectId, since: since.toISOString(), until: now.toISOString() };
  // Note: visits/count truncates `until` to 00:00 UTC day boundary, dropping all of today's visits.
  // visits/aggregate with `by: 'environment'` (default production filter) returns the true deduplicated
  // total across the full [since, until] window up to `now`, matching the Vercel Analytics dashboard.
  const [envRes, seriesRes, pagesRes, countriesRes, devicesRes, refsRes, osRes] = await Promise.all([
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by: 'environment', limit: 5 }, token, teamId).catch(() => null),
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by, limit: bucketCount + 5 }, token, teamId),
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by: 'requestPath', limit: 12 }, token, teamId),
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by: 'country', limit: 12 }, token, teamId),
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by: 'deviceType', limit: 6 }, token, teamId),
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by: 'referrerHostname', limit: 8 }, token, teamId),
    vaRequest('/v1/query/web-analytics/visits/aggregate', { ...base, by: 'osName', limit: 6 }, token, teamId)
  ]);

  const map = new Map();
  for (let i = 0; i < bucketCount; i++) {
    const iso = new Date(since.getTime() + i * stepMs).toISOString();
    const k = bucketKey(iso);
    map.set(k, { bucket: k, visitors: 0, pageviews: 0 });
  }
  for (const row of (seriesRes && Array.isArray(seriesRes.data) ? seriesRes.data : [])) {
    const t = Date.parse(row.timestamp);
    if (!Number.isFinite(t)) continue;
    const k = bucketKey(t);
    const slot = map.get(k);
    if (slot) {
      slot.visitors += +row.visitors || 0;
      slot.pageviews += +row.pageviews || 0;
    }
  }
  const series = [...map.values()];
  const pages = vaRows(pagesRes, 'requestPath');
  const countries = vaRows(countriesRes, 'country');
  const devices = vaRows(devicesRes, 'deviceType');
  const referrers = vaRows(refsRes, 'referrerHostname');
  const systems = vaRows(osRes, 'osName');
  const envRows = vaRows(envRes, 'environment');
  const prodRow = envRows.find(r => r.key === 'production');
  const envUv = prodRow ? prodRow.visitors : envRows.reduce((s, r) => s + r.visitors, 0);
  const envPv = prodRow ? prodRow.pageviews : envRows.reduce((s, r) => s + r.pageviews, 0);
  const sumPv = series.reduce((s, r) => s + r.pageviews, 0);
  const sumUv = series.reduce((s, r) => s + r.visitors, 0);
  const devPv = devices.reduce((s, r) => s + r.pageviews, 0);
  const devUv = devices.reduce((s, r) => s + r.visitors, 0);
  const hasEnv = envRows.length > 0 && (envPv > 0 || (sumPv === 0 && devPv === 0));
  const out = {
    ok: true,
    range,
    unit: by,
    since: since.toISOString(),
    until: now.toISOString(),
    fetchedAt: now.toISOString(),
    totals: {
      visitors: hasEnv && envUv > 0 ? envUv : (devUv || sumUv),
      pageviews: hasEnv ? envPv : (sumPv || devPv)
    },
    series,
    pages,
    countries,
    devices,
    referrers,
    systems
  };

  if (URL_ && TOKEN) {
    redis([['SET', cacheKey, JSON.stringify(out), 'EX', '30']]).catch(() => {});
  }
  res.setHeader('cache-control', 'no-store');
  return res.status(200).json(out);
}

