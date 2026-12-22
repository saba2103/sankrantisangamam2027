// Local test server: serves the pages and fakes the Google Sheet with a JSON file.
// From the repo folder:  node dev/server.js
// Then open http://localhost:8787/ (festival site), /pay, /contribute, /admin (PIN 1111), /scan (PIN 2222), /dashboard (PIN 3333). SMS key: sms
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { pglCore } = require('../backend/core.js');
const { generateVapidKeys, broadcastPush, subIdFor } = require('../backend/webpush.js');
const { fetchRegistrations } = require('../backend/registrations.js');

const ROOT = path.resolve(__dirname, '..');
const DB = process.env.PGL_DB || path.join(__dirname, 'test-data.json');
const PORT = +process.env.PORT || 8787;
const load = () => { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return { orders: [], log: [] }; } };
const save = d => fs.writeFileSync(DB, JSON.stringify(d, null, 2));

const pushQueue = [];
const store = {
  listOrders: () => load().orders,
  getOrder: ref => load().orders.find(o => o.ref === ref) || null,
  insertOrder: o => { const d = load(); d.orders.push(o); save(d); },
  updateOrder: (ref, patch) => { const d = load(); Object.assign(d.orders.find(o => o.ref === ref), patch); save(d); },
  deleteOrder: ref => { const d = load(); d.orders = d.orders.filter(o => o.ref !== ref); d.log = d.log.filter(e => e.ref !== ref); save(d); },
  appendLog: e => { const d = load(); d.log.push(e); save(d); },
  listLog: ref => ref ? load().log.filter(e => e.ref === ref) : load().log,
  getNextTokenNo: () => {
    const d = load(), n = parseInt(d.nextTokenNo, 10);
    if (n >= 1) return n;
    const maxExisting = (d.orders || []).reduce((m, o) => {
      const v = /^\d+$/.test(String(o.tokenNo || '')) ? parseInt(o.tokenNo, 10) : 0;
      return v > m ? v : m;
    }, 0);
    return maxExisting + 1;
  },
  setNextTokenNo: n => { const d = load(); d.nextTokenNo = Math.max(1, Math.floor(+n || 1)); save(d); },
  getTemplates: () => load().templates || {},
  setTemplates: t => { const d = load(); d.templates = t || {}; save(d); },
  getDashInstalls: () => load().dashInstalls || {},
  setDashInstalls: m => { const d = load(); d.dashInstalls = m || {}; save(d); },
  getPushSubs: () => load().pushSubs || {},
  setPushSubs: m => { const d = load(); d.pushSubs = m || {}; save(d); },
  getAccounts: () => load().accounts || {},
  setAccounts: a => { const d = load(); d.accounts = a || {}; save(d); },
  getBuildId: () => load().buildId || process.env.DEV_BUILD_ID || 'dev-1'
};
const ensureVapid = () => {
  const d = load();
  if (!d.vapid || !d.vapid.publicKey || !d.vapid.privateKey) {
    d.vapid = generateVapidKeys();
    save(d);
  }
  return d.vapid;
};
const handle = pglCore({
  settings: { adminKey: '1111', scannerKey: '2222', dashboardKey: process.env.DASHBOARD_KEY || '3333', upiId: process.env.UPI_ID || '', mealPrice: 399, teenPrice: 199, minContribution: 200, maxMeals: 12, eventCode: 'PGL', smsKey: 'sms' },
  store,
  ensureVapid,
  subIdFor,
  queuePush: job => pushQueue.push(job),
  buildId: () => store.getBuildId(),
  now: () => new Date().toISOString(),
  random: () => crypto.randomInt(1 << 30) / (1 << 30),
  hmac: msg => crypto.createHmac('sha256', 'local-test-secret').update(msg).digest('base64url'),
  withLock: fn => fn()
});

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json', '.gs': 'text/plain', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
function demoStats(range) {
  const now = new Date(), is24 = range === '24h', n = is24 ? 24 : range === '30d' ? 30 : 7, step = is24 ? 3600000 : 86400000;
  const base = is24 ? Math.floor(now.getTime() / step) * step - 23 * step : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (n - 1) * step;
  const series = Array.from({ length: n }, (_, i) => {
    const iso = new Date(base + i * step).toISOString();
    const uv = Math.max(2, Math.round(14 + 18 * Math.sin(i * 0.7) + (i % 4) * 5));
    return { bucket: is24 ? iso.slice(0, 13) + ':00:00.000Z' : iso.slice(0, 10), visitors: uv, pageviews: Math.round(uv * 1.65) };
  });
  const pv = series.reduce((s, r) => s + r.pageviews, 0), uv = Math.round(series.reduce((s, r) => s + r.visitors, 0) * 0.78);
  return {
    ok: true, demo: true, range, unit: is24 ? 'hour' : 'day', since: new Date(base).toISOString(), until: now.toISOString(), fetchedAt: now.toISOString(),
    totals: { visitors: uv, pageviews: pv }, series,
    pages: [{ key: '/', visitors: Math.round(uv * 0.94), pageviews: Math.round(pv * 0.72) }, { key: '/contribute', visitors: Math.round(uv * 0.28), pageviews: Math.round(pv * 0.18) }, { key: '/status', visitors: Math.round(uv * 0.14), pageviews: Math.round(pv * 0.10) }],
    countries: [{ key: 'IN', visitors: Math.round(uv * 0.92), pageviews: Math.round(pv * 0.93) }, { key: 'US', visitors: Math.max(1, Math.round(uv * 0.05)), pageviews: Math.max(1, Math.round(pv * 0.04)) }, { key: 'SG', visitors: Math.max(1, Math.round(uv * 0.03)), pageviews: Math.max(1, Math.round(pv * 0.03)) }],
    devices: [{ key: 'mobile', visitors: Math.round(uv * 0.91), pageviews: Math.round(pv * 0.90) }, { key: 'desktop', visitors: Math.max(1, uv - Math.round(uv * 0.91)), pageviews: Math.max(1, pv - Math.round(pv * 0.90)) }],
    referrers: [{ key: '', visitors: Math.round(uv * 0.88), pageviews: Math.round(pv * 0.88) }, { key: 'chat.whatsapp.com', visitors: Math.max(1, uv - Math.round(uv * 0.88)), pageviews: Math.max(1, pv - Math.round(pv * 0.88)) }],
    systems: [{ key: 'Android', visitors: Math.round(uv * 0.54), pageviews: Math.round(pv * 0.53) }, { key: 'iOS', visitors: Math.round(uv * 0.37), pageviews: Math.round(pv * 0.37) }, { key: 'macOS', visitors: Math.max(1, Math.round(uv * 0.06)), pageviews: Math.max(1, Math.round(pv * 0.06)) }, { key: 'Windows', visitors: Math.max(1, Math.round(uv * 0.03)), pageviews: Math.max(1, Math.round(pv * 0.04)) }]
  };
}
http.createServer((req, res) => {
  const [pathname, qs] = req.url.split('?'), params = new URLSearchParams(qs || '');
  if (req.method === 'GET' && /^\/api(\/pgl)?$/.test(pathname) && params.get('stats')) {
    const r = ['24h', '7d', '30d'].includes(params.get('range')) ? params.get('range') : '7d';
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(demoStats(r)));
  }
  if (req.method === 'GET' && /^\/api(\/pgl)?$/.test(pathname) && params.get('registrations')) {
    return fetchRegistrations({ fresh: params.get('fresh') === '1' })
      .then(d => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); })
      .catch(e => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: e.message })); });
  }
  // /api = the pages; /api?sms=sms = pretend SMS forwarder (POST {"text": "..."})
  if (req.method === 'POST' && /^\/api(\/pgl)?$/.test(pathname)) {
    const sms = params.get('sms');
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      let out;
      try {
        let b = JSON.parse(body);
        if (sms) b = { action: 'ingestCredit', key: sms, from: b.from, text: b.text };
        out = b.action === 'saveTicketImage' ? { ok: true } : handle(b);
        while (pushQueue.length) {
          const job = pushQueue.shift();
          const d = load();
          if (d.vapid && d.pushSubs && Object.keys(d.pushSubs).length) {
            const r = await broadcastPush(d.pushSubs, job.payload, d.vapid, job.onlySubId);
            if (r.prunedIds && r.prunedIds.length) {
              r.prunedIds.forEach(id => { delete d.pushSubs[id]; });
              save(d);
            }
          }
        }
      } catch { out = { ok: false, error: 'Bad request' }; }
      setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); }, 150);
    });
    return;
  }
  let url = decodeURIComponent(pathname);
  if (url === '/contribute') url = '/pay';
  if (/^\/(pay|status|admin|scan|stats|dashboard|registrations)$/.test(url)) url += '.html'; // clean URLs, same as vercel.json
  const file = path.join(ROOT, url.endsWith('/') ? url + 'index.html' : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, {'content-type': 'text/html; charset=utf-8'}); return res.end(fs.readFileSync(path.join(ROOT, '404.html'))); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Sangamam test server: http://localhost:${PORT}/  (data: ${DB})`));
