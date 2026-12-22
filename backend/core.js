/* =====================================================================
   PONGAL PAYMENTS · shared backend logic
   ---------------------------------------------------------------------
   The same file runs in two places:
     - Google Apps Script (copied in as core.gs), storing rows in a Sheet
     - dev/server.js on a laptop, storing rows in a JSON file for testing
   Each host passes in an `env` with storage, HMAC, clock and settings.
   ===================================================================== */

var PGL_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
var TOKEN_PREFIX = 'PGL1';

function pglCore(env) {
  var S = env.settings;

  function err(code, message) { var e = new Error(message); e.code = code; return e; }
  function str(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 60); }
  function doorKey(d) { return String(d || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function doorLabel(d) {
    // Canvas & Cove flat numbers look like C027: "c 27" / "c-027" / "C027" -> "C027". Other formats stay as typed, tidied.
    var k = doorKey(d), m = k.match(/^([A-Z]+)(\d+)$/);
    return m ? m[1] + (m[2].length < 3 ? ('000' + m[2]).slice(-3) : m[2]) : str(d, 12).toUpperCase();
  }
  function randomCode(n) {
    var s = '';
    for (var i = 0; i < n; i++) s += PGL_ALPHABET.charAt(Math.floor(env.random() * PGL_ALPHABET.length));
    return s;
  }
  function requireKey(key, role) {
    if (role === 'dashboard' && !S.dashboardKey) throw err('auth', 'DASHBOARD_KEY is not set in Vercel yet');
    var ok = role === 'admin' ? key === S.adminKey
      : role === 'dashboard' ? key === S.dashboardKey
      : role === 'sms' ? (!!S.smsKey && key === S.smsKey)
      : (key === S.scannerKey || key === S.adminKey);
    if (!key || !ok) throw err('auth', 'Wrong PIN');
  }
  function sign(ref, meals) { return env.hmac(TOKEN_PREFIX + '.' + ref + '.' + meals).slice(0, 16); }
  function tokenFor(o) { return TOKEN_PREFIX + '.' + o.ref + '.' + o.meals + '.' + sign(o.ref, o.meals); }
  function noteFor(ref, door, name) {
    // UPI notes are short; keep it under ~40 chars so every app shows it whole.
    return str(S.eventCode + ' ' + ref + ' ' + door + ' ' + name, 40);
  }
  function fmtTokenNo(n) {
    var s = String(Math.max(1, Math.floor(+n || 1)));
    return s.length < 3 ? ('000' + s).slice(-3) : s;
  }
  function cleanTokenNo(v) {
    var t = str(v, 12).replace(/^#/, '');
    if (!t) return '';
    return /^\d+$/.test(t) ? fmtTokenNo(+t) : t.toUpperCase();
  }
  function nextTokenInfo() {
    var n = Math.max(1, Math.floor(+((env.store.getNextTokenNo && env.store.getNextTokenNo()) || 1)));
    return { nextTokenNo: n, nextCouponNo: fmtTokenNo(n) };
  }
  function issueTokenNo() {
    var info = nextTokenInfo();
    if (env.store.setNextTokenNo) env.store.setNextTokenNo(info.nextTokenNo + 1);
    return info.nextCouponNo;
  }
  function markAutoPaid(o, c, info) {
    var patch = { status: 'paid', paidAt: env.now(), paidBy: 'auto', utr: c.utr, paidAmount: c.amount };
    if (+o.meals > 0 && !o.tokenNo) patch.tokenNo = issueTokenNo();
    env.store.updateOrder(o.ref, patch);
    for (var k in patch) o[k] = patch[k];
    log(o, 'status:paid', 0, 'sms', 'auto', info);
  }
  function paise(n) { return Math.round(+n * 100); }
  // Reads a bank / UPI app credit alert. Returns null for debits and anything else.
  function parseCredit(text) {
    var t = String(text || '').replace(/\s+/g, ' ');
    var c = t.search(/credited|received|deposited|\bcredit\b/i);
    if (c < 0) return null;
    var d = t.search(/debited|\bsent\b|paid to|withdrawn|\bdebit\b/i);
    if (d >= 0 && d < c) return null;
    if (/\botp\b|one time password/i.test(t)) return null;
    var m = t.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (!m) return null;
    var amount = +m[1].replace(/,/g, '');
    if (!(amount > 0)) return null;
    var u = t.match(/(?:utr|ref(?:erence)?(?: no\.?| number)?|upi)[^\d]{0,12}(\d{12})\b/i) || t.match(/\b(\d{12})\b/);
    return { amount: amount, utr: u ? u[1] : '' };
  }
  // price for ages 11 to 18; falls back to the adult price where it isn't set
  function tp() { return S.teenPrice == null || isNaN(S.teenPrice) ? S.mealPrice : S.teenPrice; }
  function upi() { return String(S.upiId || '').replace(/\s+/g, ''); }
  function publicOrder(o) {
    return {
      ref: o.ref, tokenNo: o.tokenNo || '', door: o.door, name: o.name, meals: +o.meals, kids: +o.kids || 0, teens: +o.teens || 0, contribution: +o.contribution,
      amount: +o.amount, note: o.note, status: o.status, createdAt: o.createdAt,
      paidAt: o.paidAt || null, used: +o.used || 0, lastUsedAt: o.lastUsedAt || null,
      autoPaid: o.paidBy === 'auto', claimedUtr: o.claimedUtr || ''
    };
  }
  function adminOrder(o) {
    var p = publicOrder(o);
    p.phone = o.phone || ''; p.paidBy = o.paidBy || ''; p.viewKey = o.viewKey; p.utr = o.utr || ''; p.waSentAt = o.waSentAt || ''; p.saidPaidAt = o.saidPaidAt || ''; p.remindedAt = o.remindedAt || ''; p.thanksSentAt = o.thanksSentAt || ''; p.couponRemindedAt = o.couponRemindedAt || '';
    if (o.status === 'paid' && +o.meals > 0) p.token = tokenFor(o);
    return p;
  }
  function dashboardOrder(o) {
    return {
      ref: o.ref, tokenNo: o.tokenNo || '', door: o.door, name: o.name,
      meals: +o.meals || 0, kids: +o.kids || 0, teens: +o.teens || 0,
      contribution: +o.contribution || 0, amount: +o.amount || 0,
      status: o.status, createdAt: o.createdAt, paidAt: o.paidAt || null,
      saidPaidAt: o.saidPaidAt || null,
      used: +o.used || 0, lastUsedAt: o.lastUsedAt || null
    };
  }
  function log(o, action, count, method, by, detail, extra) {
    var e = { time: env.now(), ref: o.ref, door: o.door, action: action, count: count || 0, method: method || '', by: str(by, 30) };
    if (detail) e.detail = str(detail, 200);
    for (var x in extra || {}) e[x] = extra[x];
    env.store.appendLog(e);
  }

  var TEMPLATE_KEYS = ['coupon', 'reminder', 'thanks', 'paymentFollowup', 'residentHelp'];
  function getTemplates() {
    var raw = (env.store.getTemplates && env.store.getTemplates()) || {}, out = {};
    for (var i = 0; i < TEMPLATE_KEYS.length; i++) {
      var k = TEMPLATE_KEYS[i];
      if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k];
    }
    return out;
  }

  function getDashInstalls() {
    var raw = (env.store.getDashInstalls && env.store.getDashInstalls()) || {}, out = {};
    for (var id in raw) {
      if (Object.prototype.hasOwnProperty.call(raw, id) && raw[id] && typeof raw[id] === 'object') out[id] = raw[id];
    }
    return out;
  }

  function dashInstallSummary() {
    var map = getDashInstalls(), ids = Object.keys(map);
    var cutoff = Date.parse(env.now()) - 7 * 86400000;
    var active7d = 0, android = 0, ios = 0;
    for (var i = 0; i < ids.length; i++) {
      var d = map[ids[i]] || {};
      if (d.platform === 'ios') ios++;
      else android++;
      if (d.lastActiveAt && Date.parse(d.lastActiveAt) >= cutoff) active7d++;
    }
    return { installed: ids.length, active7d: active7d, android: android, ios: ios };
  }

  function getPushSubs() {
    var raw = (env.store.getPushSubs && env.store.getPushSubs()) || {}, out = {};
    for (var id in raw) {
      if (Object.prototype.hasOwnProperty.call(raw, id) && raw[id] && raw[id].endpoint && raw[id].keys) out[id] = raw[id];
    }
    return out;
  }

  function fmtInrNum(n) {
    var s = String(Math.round(+n || 0));
    return s.length <= 3 ? s : s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3);
  }

  function saidPaidPushPayload(o) {
    var meals = +o.meals || 0, contrib = +o.contribution || 0, amt = +o.amount || 0;
    var kind = meals > 0 && contrib > 0 ? 'Feast + Fund' : meals > 0 ? 'Feast' : 'Contribution';
    var emoji = meals > 0 ? '💰' : '🙏';
    var title = emoji + ' ₹' + fmtInrNum(amt) + ' · Flat ' + o.door + ' (' + kind + ')';
    var parts = [o.name];
    if (meals > 0) parts.push(meals + ' plate' + (meals === 1 ? '' : 's'));
    if (meals > 0 && contrib > 0) parts.push('₹' + fmtInrNum(contrib) + ' fund');
    return {
      title: title,
      body: parts.join(' · ') + ' — tapped "Yes, I\'ve paid"',
      tag: 'pgl-paid-' + o.ref,
      ref: o.ref,
      door: o.door,
      amount: amt,
      kind: meals > 0 ? 'feast' : 'contribute',
      url: '/dashboard'
    };
  }

  var actions = {
    config: function () {
      var out = { mealPrice: S.mealPrice, teenPrice: tp(), minContribution: S.minContribution, eventCode: S.eventCode, templates: getTemplates() };
      if (upi()) out.upiId = upi();
      return out;
    },

    dashboardList: function (p) {
      requireKey(p && p.key, 'dashboard');
      var list = env.store.listOrders().filter(function (o) { return o.status !== 'cancelled'; });
      return { orders: list.map(dashboardOrder).reverse(), mealPrice: S.mealPrice, teenPrice: tp(), fetchedAt: env.now() };
    },

    dashboardAppPing: function (p) {
      requireKey(p && p.key, 'dashboard');
      var id = String((p && p.deviceId) || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      var ev = String((p && p.event) || '');
      if (id.length < 6) throw err('input', 'Bad device ID');
      if (['installed', 'active', 'uninstalled'].indexOf(ev) < 0) throw err('input', 'Bad event');
      var plat = (p && p.platform) === 'ios' ? 'ios' : 'android';
      return env.withLock(function () {
        var map = getDashInstalls();
        if (ev === 'uninstalled') {
          delete map[id];
        } else {
          var prev = map[id] || {}, now = env.now();
          map[id] = { platform: plat, installedAt: prev.installedAt || now, lastActiveAt: now };
        }
        if (env.store.setDashInstalls) env.store.setDashInstalls(map);
        return { dashInstalls: dashInstallSummary() };
      });
    },

    dashboardPushConfig: function (p) {
      requireKey(p && p.key, 'dashboard');
      return env.withLock(function () {
        var vapid = env.ensureVapid ? env.ensureVapid() : null;
        var subs = getPushSubs();
        var ep = String((p && p.endpoint) || '');
        var sid = (ep && env.subIdFor) ? env.subIdFor(ep) : '';
        return {
          publicKey: (vapid && vapid.publicKey) || '',
          subscribed: !!(sid && subs[sid]),
          subscriberCount: Object.keys(subs).length
        };
      });
    },

    dashboardPushSubscribe: function (p) {
      requireKey(p && p.key, 'dashboard');
      var sub = p && p.subscription;
      var ep = String((sub && sub.endpoint) || '').trim();
      var p256dh = String((sub && sub.keys && sub.keys.p256dh) || '').trim();
      var auth = String((sub && sub.keys && sub.keys.auth) || '').trim();
      if (!/^https?:\/\//i.test(ep) || ep.length > 700 || p256dh.length < 40 || auth.length < 12) {
        throw err('input', 'Invalid push subscription');
      }
      return env.withLock(function () {
        if (env.ensureVapid) env.ensureVapid();
        var subs = getPushSubs();
        var sid = env.subIdFor ? env.subIdFor(ep) : ('s_' + ep.slice(-24));
        var plat = (p && p.platform) === 'ios' ? 'ios' : (p && p.platform) === 'desktop' ? 'desktop' : 'android';
        subs[sid] = {
          endpoint: ep,
          keys: { p256dh: p256dh, auth: auth },
          deviceId: String((p && p.deviceId) || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40),
          platform: plat,
          updatedAt: env.now()
        };
        if (env.store.setPushSubs) env.store.setPushSubs(subs);
        return { subscribed: true, subscriberCount: Object.keys(subs).length };
      });
    },

    dashboardPushUnsubscribe: function (p) {
      requireKey(p && p.key, 'dashboard');
      var ep = String((p && p.endpoint) || '').trim();
      var dev = String((p && p.deviceId) || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
      return env.withLock(function () {
        var subs = getPushSubs();
        if (ep && env.subIdFor) delete subs[env.subIdFor(ep)];
        if (dev) {
          for (var k in subs) {
            if (subs[k] && subs[k].deviceId === dev && (!ep || subs[k].endpoint === ep)) delete subs[k];
          }
        }
        if (env.store.setPushSubs) env.store.setPushSubs(subs);
        return { subscribed: false, subscriberCount: Object.keys(subs).length };
      });
    },

    dashboardPushTest: function (p) {
      requireKey(p && p.key, 'dashboard');
      return env.withLock(function () {
        var subs = getPushSubs();
        var ep = String((p && p.endpoint) || '').trim();
        var sid = (ep && env.subIdFor) ? env.subIdFor(ep) : '';
        if (!sid || !subs[sid]) throw err('input', 'Turn on alerts on this device first');
        if (env.queuePush) {
          env.queuePush({
            onlySubId: sid,
            payload: {
              title: '💰 Ka-ching! Test payment alert',
              body: 'Flat A123 · ₹798 (2 plates) — push notifications are working!',
              tag: 'pgl-test-' + Date.now(),
              kind: 'test',
              url: '/dashboard'
            }
          });
        }
        return { sent: true };
      });
    },

    createOrder: function (p) {
      var door = doorLabel(p.door), name = str(p.name, 40), phone = str(p.phone, 15).replace(/[^\d+]/g, '');
      // meals = everyone on the coupon; teens = how many pay the teen price (11 to 18);
      // kids = how many eat free (10 and under, they still need a seat at the entry)
      var meals = Math.floor(+p.meals || 0), kids = Math.floor(+p.kids || 0), teens = Math.floor(+p.teens || 0), contribution = Math.floor(+p.contribution || 0);
      if (!doorKey(door) || doorKey(door).length > 8) throw err('input', 'Enter your flat number, like A123');
      if (name.length < 2) throw err('input', 'Enter your name');
      if (meals < 0 || meals > S.maxMeals) throw err('input', 'Meals must be between 0 and ' + S.maxMeals);
      if (kids < 0 || teens < 0 || kids + teens > meals) throw err('input', 'Check the number of kids');
      if (kids && kids === meals) throw err('input', 'Add at least one person aged 11 or up');
      if (contribution < 0 || contribution > 100000) throw err('input', 'Check the contribution amount');
      if (contribution > 0 && contribution < S.minContribution) throw err('input', 'Minimum contribution is ₹' + S.minContribution);
      var amount = (meals - kids - teens) * S.mealPrice + teens * tp() + contribution;
      if (amount <= 0) throw err('input', 'Pick at least one meal or a contribution');
      phone = phone.replace(/^\+/, '').replace(/^0/, '');
      if (/^[6-9]\d{9}$/.test(phone)) phone = '91' + phone;
      if (!/^91[6-9]\d{9}$/.test(phone)) throw err('input', 'Enter your 10-digit WhatsApp number');
      return env.withLock(function () {
        var ref;
        for (var tries = 0; tries < 20; tries++) { ref = randomCode(4); if (!env.store.getOrder(ref)) break; }
        var o = {
          ref: ref, createdAt: env.now(), door: door, doorKey: doorKey(door), name: name, phone: phone,
          meals: meals, kids: kids, teens: teens, contribution: contribution, amount: amount, note: noteFor(ref, door, name),
          status: 'pending', paidAt: '', paidBy: '', viewKey: randomCode(8), used: 0, lastUsedAt: ''
        };
        env.store.insertOrder(o);
        log(o, 'created', meals, 'web', name);
        var out = publicOrder(o); out.phone = o.phone;
        var res = { order: out, viewKey: o.viewKey };
        if (upi()) res.upiId = upi();
        return res;
      });
    },

    getOrder: function (p) {
      var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
      if (!o || o.viewKey !== p.viewKey) throw err('notfound', 'Booking not found');
      var out = publicOrder(o);
      if (o.status === 'paid' && +o.meals > 0) out.token = tokenFor(o);
      out.phone = o.phone || '';
      var res = { order: out, templates: getTemplates() };
      if (upi()) res.upiId = upi();
      return res;
    },

    // Returns desk-confirmed (paid) and desk-marked unpaid (not paid) bookings for this device's saved {ref, viewKey} list.
    myOrders: function (p) {
      var items = Array.isArray(p.items) ? p.items.slice(0, 25) : [];
      var seen = {}, orders = [], prune = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        var ref = str(it.ref, 8).toUpperCase(), vk = str(it.viewKey, 20);
        if (!ref || seen[ref]) continue;
        seen[ref] = 1;
        var o = env.store.getOrder(ref);
        if (!o || o.viewKey !== vk || o.status === 'cancelled') {
          prune.push(ref);
          continue;
        }
        if (o.status === 'paid' || o.status === 'unpaid') {
          var out = publicOrder(o);
          out.viewKey = o.viewKey;
          out.phone = o.phone || '';
          orders.push(out);
        }
      }
      orders.sort(function (a, b) {
        var ua = a.status === 'unpaid' ? 0 : 1, ub = b.status === 'unpaid' ? 0 : 1;
        if (ua !== ub) return ua - ub;
        var ta = a.paidAt || a.createdAt || '', tb = b.paidAt || b.createdAt || '';
        return ta < tb ? 1 : ta > tb ? -1 : 0;
      });
      var res = { orders: orders, prune: prune };
      if (upi()) res.upiId = upi();
      return res;
    },

    // Resident fixes their WhatsApp number from their booking page.
    updatePhone: function (p) {
      var phone = String(p.phone || '').replace(/[^\d]/g, '').replace(/^0/, '');
      if (/^[6-9]\d{9}$/.test(phone)) phone = '91' + phone;
      if (!/^91[6-9]\d{9}$/.test(phone)) throw err('input', 'Enter your 10-digit WhatsApp number');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o || o.viewKey !== p.viewKey) throw err('notfound', 'Booking not found');
        env.store.updateOrder(o.ref, { phone: phone });
        log(o, 'phone', 0, 'web', o.name, 'WhatsApp number changed');
        return { phone: phone };
      });
    },

    adminList: function (p) {
      requireKey(p.key, 'admin');
      var info = nextTokenInfo();
      var res = { orders: env.store.listOrders().map(adminOrder).reverse(), nextTokenNo: info.nextTokenNo, nextCouponNo: info.nextCouponNo, templates: getTemplates(), dashInstalls: dashInstallSummary() };
      if (upi()) res.upiId = upi();
      return res;
    },

    adminSetTemplates: function (p) {
      requireKey(p.key, 'admin');
      var src = (p && p.templates && typeof p.templates === 'object') ? p.templates : {};
      return env.withLock(function () {
        var cur = getTemplates(), next = {};
        for (var i = 0; i < TEMPLATE_KEYS.length; i++) {
          var k = TEMPLATE_KEYS[i];
          var val = Object.prototype.hasOwnProperty.call(src, k) ? src[k] : cur[k];
          if (typeof val === 'string') {
            var clean = val.replace(/\r\n/g, '\n').replace(/\r/g, '\n').slice(0, 1500);
            if (clean.trim()) next[k] = clean;
          }
        }
        if (env.store.setTemplates) env.store.setTemplates(next);
        log({ ref: '', door: '' }, 'templates', 0, 'admin', p.by, 'Updated WhatsApp message templates');
        return { templates: next };
      });
    },

    adminSetNextToken: function (p) {
      requireKey(p.key, 'admin');
      var raw = String(p.nextTokenNo == null ? '' : p.nextTokenNo).trim().replace(/^#/, '');
      if (!/^\d+$/.test(raw)) throw err('input', 'Enter a coupon number (e.g. 001)');
      var n = Math.floor(+raw);
      if (!isFinite(n) || n < 1 || n > 99999) throw err('input', 'Coupon number must be between 001 and 99999');
      return env.withLock(function () {
        if (env.store.setNextTokenNo) env.store.setNextTokenNo(n);
        var info = nextTokenInfo();
        log({ ref: '', door: '' }, 'nexttoken', n, 'admin', p.by, 'Next coupon number set to ' + info.nextCouponNo);
        return info;
      });
    },

    adminLog: function (p) {
      requireKey(p.key, 'admin');
      return { log: env.store.listLog().slice().reverse() };
    },

    adminSetStatus: function (p) {
      requireKey(p.key, 'admin');
      var status = p.status;
      if (['paid', 'pending', 'unpaid', 'cancelled'].indexOf(status) < 0) throw err('input', 'Bad status');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o) throw err('notfound', 'Booking not found');
        if (status !== 'paid' && +o.used > 0) throw err('state', 'Meals were already served on this coupon');
        var patch = { status: status, paidAt: status === 'paid' ? env.now() : '', paidBy: status === 'paid' ? str(p.by, 30) : '' };
        if (status === 'paid' && +o.meals > 0 && !o.tokenNo) patch.tokenNo = issueTokenNo();
        else if (status !== 'paid' && o.tokenNo) patch.tokenNo = '';
        if (status === 'unpaid') patch.saidPaidAt = '';
        env.store.updateOrder(o.ref, patch);
        log(o, 'status:' + status, 0, 'admin', p.by, patch.tokenNo ? 'Coupon #' + patch.tokenNo : '');
        for (var k in patch) o[k] = patch[k];
        var info = nextTokenInfo();
        return { order: adminOrder(o), nextTokenNo: info.nextTokenNo, nextCouponNo: info.nextCouponNo };
      });
    },

    adminUpdateOrder: function (p) {
      requireKey(p.key, 'admin');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o) throw err('notfound', 'Booking not found');
        var door = p.door != null ? doorLabel(p.door) : o.door;
        if (!doorKey(door) || doorKey(door).length > 8) throw err('input', 'Enter a flat number, like A123');
        var name = p.name != null ? str(p.name, 40) : o.name;
        if (name.length < 1) throw err('input', 'Enter a name');
        var phone = p.phone != null ? String(p.phone).replace(/[^\d+]/g, '').replace(/^\+/, '').replace(/^0/, '') : (o.phone || '');
        if (/^[6-9]\d{9}$/.test(phone)) phone = '91' + phone;
        if (phone && !/^\d{10,15}$/.test(phone)) throw err('input', 'Enter a valid 10-digit WhatsApp number');
        var teens = p.teens != null ? Math.floor(+p.teens || 0) : (+o.teens || 0);
        var kids = p.kids != null ? Math.floor(+p.kids || 0) : (+o.kids || 0);
        var meals = p.adults != null ? (Math.floor(+p.adults || 0) + teens + kids) : (p.meals != null ? Math.floor(+p.meals || 0) : (+o.meals || 0));
        if (meals < 0 || meals > 50 || teens < 0 || kids < 0 || teens + kids > meals) throw err('input', 'Check the plate counts');
        var contribution = p.contribution != null ? Math.floor(+p.contribution || 0) : (+o.contribution || 0);
        if (contribution < 0 || contribution > 500000) throw err('input', 'Check the contribution amount');
        var calcAmt = (meals - kids - teens) * S.mealPrice + teens * tp() + contribution;
        var amount = (p.amount != null && p.amount !== '' && isFinite(+p.amount)) ? Math.round(+p.amount) : calcAmt;
        if (amount < 0 || (meals === 0 && contribution === 0 && amount === 0)) throw err('input', 'Booking needs plates or a contribution');
        var used = p.used != null ? Math.floor(+p.used || 0) : (+o.used || 0);
        if (used < 0 || used > meals) throw err('input', 'Served meals must be between 0 and ' + meals);
        var status = p.status || o.status;
        if (['paid', 'pending', 'unpaid', 'cancelled'].indexOf(status) < 0) throw err('input', 'Bad status');
        var oldAutoNote = noteFor(o.ref, o.door, o.name);
        var rawNote = p.note != null ? str(p.note, 60) : o.note;
        var note = (!rawNote || rawNote === oldAutoNote) ? noteFor(o.ref, door, name) : rawNote;
        var tokenNo = p.tokenNo != null ? cleanTokenNo(p.tokenNo) : (o.tokenNo || '');
        if (status === 'paid' && meals > 0 && !tokenNo && (p.tokenNo == null || o.status !== 'paid')) tokenNo = issueTokenNo();
        else if ((status !== 'paid' || meals === 0) && p.tokenNo == null) tokenNo = '';
        var patch = {
          door: door, doorKey: doorKey(door), name: name, phone: phone,
          meals: meals, teens: teens, kids: kids, contribution: contribution,
          amount: amount, used: used, status: status, note: note, tokenNo: tokenNo
        };
        if (status === 'paid' && o.status !== 'paid') { patch.paidAt = env.now(); patch.paidBy = str(p.by, 30); }
        else if (status !== 'paid' && o.status === 'paid') { patch.paidAt = ''; patch.paidBy = ''; }
        if (status === 'unpaid' && o.status !== 'unpaid') patch.saidPaidAt = '';
        env.store.updateOrder(o.ref, patch);
        for (var k in patch) o[k] = patch[k];
        log(o, 'edited', meals, 'admin', p.by, (tokenNo ? '#' + tokenNo + ' · ' : '') + door + ' · ' + name + ' · Rs ' + amount);
        var info = nextTokenInfo();
        return { order: adminOrder(o), nextTokenNo: info.nextTokenNo, nextCouponNo: info.nextCouponNo };
      });
    },

    adminDeleteOrder: function (p) {
      requireKey(p.key, 'admin');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o) throw err('notfound', 'Booking not found');
        env.store.deleteOrder(o.ref);
        return { deleted: o.ref };
      });
    },

    // Called by the SMS forwarder on the phone that receives the money (or the
    // Gmail alert script). Marks the matching waiting booking paid, no desk needed.
    ingestCredit: function (p) {
      requireKey(p.key, 'sms');
      var text = str(p.text, 600), c = parseCredit(text);
      if (!c) return { matched: false, reason: 'not a credit alert' };
      return env.withLock(function () {
        if (c.utr && env.store.listOrders().some(function (o) { return o.utr === c.utr; })) return { matched: false, reason: 'duplicate', utr: c.utr };
        var pending = env.store.listOrders().filter(function (o) { return o.status === 'pending' || o.status === 'unpaid'; });
        var since = Date.parse(env.now()) - (S.matchMinutes || 30) * 60000;
        var same = function (o) { return paise(o.amount) === paise(c.amount); };
        var recent = function (o) { return Date.parse(o.createdAt) > since || Date.parse(o.payOpenedAt || 0) > since; };
        // 0) the resident already pasted this UPI ref on their booking page
        var byClaim = c.utr ? pending.filter(function (o) { return o.claimedUtr === c.utr; }) : [];
        // 1) the note made it into the alert: "PGL K7M3 ..."
        var byRef = pending.filter(function (o) { return new RegExp('\\b' + S.eventCode + '\\W*' + o.ref + '\\b', 'i').test(text); });
        // 2) the amount, among bookings started in the last 30 minutes (old abandoned
        //    ones would clash), else among all waiting bookings if only one has it
        var open = pending.filter(function (o) { return same(o) && !o.claimedUtr; });
        var byAmt = open.filter(recent);
        if (!byAmt.length) byAmt = open;
        var hit = byClaim.length === 1 ? byClaim[0] : byRef.length === 1 && paise(byRef[0].amount) <= paise(c.amount) ? byRef[0] : byAmt.length === 1 ? byAmt[0] : null;
        var info = 'Rs ' + c.amount + (c.utr ? ' UTR ' + c.utr : '') + (p.from ? ' via ' + str(p.from, 20) : '');
        if (!hit) {
          log({ ref: '', door: '' }, 'credit:unmatched', 0, 'sms', 'auto', info + (byAmt.length > 1 ? ' (' + byAmt.length + ' bookings waiting with this amount)' : '') + ' :: ' + text, { utr: c.utr, amount: c.amount });
          return { matched: false, reason: byAmt.length > 1 ? 'ambiguous' : 'no booking with this amount', amount: c.amount };
        }
        markAutoPaid(hit, c, info);
        return { matched: true, ref: hit.ref };
      });
    },

    // Resident pastes the 12-digit UPI ref from their payment app. Matches a credit
    // that already arrived, or is kept so the next alert with that ref matches.
    claimUtr: function (p) {
      var utr = String(p.utr || '').replace(/\D/g, '');
      if (!/^\d{12}$/.test(utr)) throw err('input', 'The UPI reference is the 12-digit number in your payment app (UTR / UPI Ref No.)');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o || o.viewKey !== p.viewKey) throw err('notfound', 'Booking not found');
        if (o.status !== 'pending' && o.status !== 'unpaid') return { order: publicOrder(o) };
        if (env.store.listOrders().some(function (x) { return x.utr === utr || (x.claimedUtr === utr && x.ref !== o.ref); })) throw err('input', 'This UPI reference is already used on another booking. Ask the payment desk.');
        var credit = env.store.listLog().filter(function (e) { return e.action === 'credit:unmatched' && e.utr === utr; })[0];
        if (credit && paise(credit.amount) >= paise(o.amount)) {
          markAutoPaid(o, { utr: utr, amount: credit.amount }, 'Rs ' + credit.amount + ' UTR ' + utr + ' (ref given by resident)');
        } else {
          env.store.updateOrder(o.ref, { claimedUtr: utr }); o.claimedUtr = utr;
          log(o, 'utr:claimed', 0, 'web', o.name, 'UTR ' + utr + (credit ? ' (credit found but amount is Rs ' + credit.amount + ')' : ' (waiting for the bank alert)'));
        }
        return { order: publicOrder(o) };
      });
    },
    saidPaid: function (p) {
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o || o.viewKey !== p.viewKey || (o.status !== 'pending' && o.status !== 'unpaid')) return {};
        var now = env.now();
        var wasUnpaid = o.status === 'unpaid';
        var shouldNotify = wasUnpaid || !o.saidPaidAt || (Date.parse(now) - Date.parse(o.saidPaidAt) > 60000);
        var patch = { saidPaidAt: now };
        if (wasUnpaid) patch.status = 'pending';
        env.store.updateOrder(o.ref, patch);
        o.saidPaidAt = now;
        if (wasUnpaid) o.status = 'pending';
        log(o, 'saidpaid', 0, 'web', o.name, wasUnpaid ? 'Moved back to waiting' : '');
        if (shouldNotify && env.queuePush) {
          env.queuePush({ payload: saidPaidPushPayload(o) });
        }
        return { status: o.status, saidPaidAt: now };
      });
    },
    touchPay: function (p) {
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o || o.viewKey !== p.viewKey || (o.status !== 'pending' && o.status !== 'unpaid')) return {};
        env.store.updateOrder(o.ref, { payOpenedAt: env.now() });
        return {};
      });
    },

    // Server-side only (WhatsApp bot): looks up a booking from "ref + viewKey".
    ticketFor: function (p) {
      if (!p.internal) throw err('input', 'Unknown action');
      var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
      if (!o || o.viewKey !== str(p.viewKey, 12).toUpperCase()) return { order: null };
      return { order: publicOrder(o), phone: o.phone || '' };
    },
    adminLogWhatsApp: function (p) {
      requireKey(p.key, 'admin');
      var remind = p.kind === 'remind';
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o) throw err('notfound', 'Booking not found');
        var at = env.now();
        var cr = p.kind === 'couponremind';
        var field = remind ? 'remindedAt' : cr ? 'couponRemindedAt' : p.kind === 'thanks' ? 'thanksSentAt' : 'waSentAt', patch = {};
        patch[field] = at;
        var autoUnpaid = remind && o.status === 'pending';
        if (autoUnpaid) {
          patch.status = 'unpaid';
          patch.saidPaidAt = '';
        }
        env.store.updateOrder(o.ref, patch);
        for (var k in patch) o[k] = patch[k];
        log(o, remind ? 'whatsapp:remind' : cr ? 'whatsapp:couponremind' : p.kind === 'thanks' ? 'whatsapp:thanks' : 'whatsapp', 0, 'desk', p.by, 'to ' + (o.phone || ''));
        if (autoUnpaid) log(o, 'status:unpaid', 0, 'desk', p.by, 'Payment not received');
        return { at: at, status: o.status, saidPaidAt: o.saidPaidAt || '' };
      });
    },
    markWhatsApp: function (p) {
      if (!p.internal) throw err('input', 'Unknown action');
      return env.withLock(function () {
        var o = env.store.getOrder(p.ref);
        if (!o) return {};
        env.store.updateOrder(o.ref, { waSentAt: env.now() });
        log(o, 'whatsapp', 0, 'whatsapp', str(p.to, 15));
        return {};
      });
    },

    scanVerify: function (p) {
      requireKey(p.key, 'scanner');
      var parts = String(p.token || '').trim().split('.');
      if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) throw err('invalid', 'Not a festival coupon');
      var ref = parts[1], meals = parts[2];
      if (sign(ref, meals) !== parts[3]) throw err('invalid', 'Fake or damaged coupon. Signature does not match.');
      var o = env.store.getOrder(ref);
      if (!o) throw err('invalid', 'Coupon not found');
      if (o.status !== 'paid') throw err('invalid', 'This booking is not marked paid (' + o.status + ')');
      if (String(o.meals) !== meals) throw err('invalid', 'Coupon is out of date. Ask the desk to reissue it.');
      return { order: publicOrder(o), log: env.store.listLog(o.ref) };
    },

    scanSearch: function (p) {
      requireKey(p.key, 'scanner');
      var k = doorKey(p.door);
      if (!k) throw err('input', 'Enter a flat number');
      var list = env.store.listOrders().filter(function (o) { return o.doorKey === k && o.status !== 'cancelled'; });
      return { orders: list.map(function (o) { var r = publicOrder(o); r.log = env.store.listLog(o.ref); return r; }) };
    },

    scanList: function (p) {
      requireKey(p.key, 'scanner');
      var byRef = {};
      env.store.listLog().forEach(function (e) {
        if (e.action === 'served' && e.ref) {
          if (!byRef[e.ref]) byRef[e.ref] = [];
          byRef[e.ref].push({ time: e.time, count: +e.count || 0, method: e.method || '', by: e.by || '' });
        }
      });
      var list = env.store.listOrders().filter(function (o) { return o.status === 'paid' && +o.meals > 0; }).slice();
      list.sort(function (a, b) {
        var an = /^\d+$/.test(String(a.tokenNo || '')) ? parseInt(a.tokenNo, 10) : 1e9;
        var bn = /^\d+$/.test(String(b.tokenNo || '')) ? parseInt(b.tokenNo, 10) : 1e9;
        if (an !== bn) return an - bn;
        var at = a.paidAt || a.createdAt || '', bt = b.paidAt || b.createdAt || '';
        return at < bt ? -1 : at > bt ? 1 : 0;
      });
      return { orders: list.map(function (o) { var r = publicOrder(o); r.entries = byRef[o.ref] || []; return r; }) };
    },

    redeem: function (p) {
      requireKey(p.key, 'scanner');
      var count = Math.floor(+p.count || 0);
      if (count < 1) throw err('input', 'Admit at least 1');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o) throw err('notfound', 'Booking not found');
        if (o.status !== 'paid') throw err('state', 'Not paid yet');
        var used = +o.used || 0, left = +o.meals - used;
        if (left <= 0) throw err('used', 'All ' + o.meals + ' meals on this coupon are already used');
        if (count > left) throw err('state', 'Only ' + left + ' meal' + (left > 1 ? 's' : '') + ' left');
        var now = env.now();
        env.store.updateOrder(o.ref, { used: used + count, lastUsedAt: now });
        o.used = used + count; o.lastUsedAt = now;
        log(o, 'served', count, p.method === 'manual' ? 'manual' : 'qr', p.by);
        return { order: publicOrder(o), log: env.store.listLog(o.ref) };
      });
    }
  };

  return function handle(req, internal) {
    if (req) req.internal = !!internal;
    try {
      var fn = actions[req && req.action];
      if (!fn) throw err('input', 'Unknown action');
      var data = fn(req);
      data.ok = true;
      return data;
    } catch (e) {
      return { ok: false, code: e.code || 'server', error: e.code ? e.message : 'Server error: ' + e.message };
    }
  };
}

if (typeof module !== 'undefined') module.exports = { pglCore: pglCore, TOKEN_PREFIX: TOKEN_PREFIX };
