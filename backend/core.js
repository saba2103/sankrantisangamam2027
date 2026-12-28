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
  function buildId() { return typeof env.buildId === 'function' ? str(env.buildId(), 24) : str(env.buildId, 24); }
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
  function dashboardOrder(o, history) {
    return {
      ref: o.ref, tokenNo: o.tokenNo || '', door: o.door, name: o.name,
      phone: o.phone || '',
      meals: +o.meals || 0, kids: +o.kids || 0, teens: +o.teens || 0,
      contribution: +o.contribution || 0, amount: +o.amount || 0,
      note: o.note || '',
      status: o.status, createdAt: o.createdAt,
      payOpenedAt: o.payOpenedAt || null,
      saidPaidAt: o.saidPaidAt || null,
      paidAt: o.paidAt || null, paidBy: o.paidBy || '',
      paidAmount: o.paidAmount != null ? +o.paidAmount : null,
      utr: o.utr || '', claimedUtr: o.claimedUtr || '',
      waSentAt: o.waSentAt || null,
      thanksSentAt: o.thanksSentAt || null,
      remindedAt: o.remindedAt || null,
      couponRemindedAt: o.couponRemindedAt || null,
      used: +o.used || 0, lastUsedAt: o.lastUsedAt || null,
      history: history || []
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

  function personKey(s) { return str(s, 40).toLowerCase(); }
  function normalizeAcctDate(d, prevDate) {
    var raw = String(d == null ? '' : d).trim();
    if (!raw) return prevDate || env.now();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      if (prevDate && !isNaN(Date.parse(prevDate))) {
        var prevIst = new Date(Date.parse(prevDate) + 19800000).toISOString().slice(0, 10);
        if (prevIst === raw) return prevDate;
      }
      var nowIso = env.now();
      var todayIst = new Date(Date.parse(nowIso) + 19800000).toISOString().slice(0, 10);
      if (raw === todayIst) return nowIso;
      return new Date(raw + 'T12:00:00+05:30').toISOString();
    }
    var ms = Date.parse(raw);
    return isNaN(ms) ? (prevDate || env.now()) : new Date(ms).toISOString();
  }

  function getAccountsState() {
    var raw = (env.store.getAccounts && env.store.getAccounts()) || {};
    var bHolder = str(raw.bookingHolder, 40) || 'Saba';
    var cHolder = str(raw.contributionHolder, 40) || 'Saba';
    var pMap = {}, pList = [];
    function ensureP(name, adj, note) {
      var clean = str(name, 40);
      if (!clean) return '';
      var k = personKey(clean);
      if (!pMap[k]) {
        pMap[k] = {
          name: clean,
          adjustment: isFinite(+adj) ? Math.round(+adj) : 0,
          note: str(note, 160)
        };
        pList.push(pMap[k]);
      } else {
        if (adj != null && isFinite(+adj)) pMap[k].adjustment = Math.round(+adj);
        if (note != null) pMap[k].note = str(note, 160);
      }
      return pMap[k].name;
    }
    if (Array.isArray(raw.people)) {
      for (var i = 0; i < raw.people.length; i++) {
        var rp = raw.people[i];
        if (typeof rp === 'string') ensureP(rp, 0, '');
        else if (rp && rp.name) ensureP(rp.name, rp.adjustment, rp.note);
      }
    } else {
      ensureP('Saba', 0, '');
    }
    bHolder = ensureP(bHolder);
    cHolder = ensureP(cHolder);

    var transfers = [];
    if (Array.isArray(raw.transfers)) {
      for (var j = 0; j < raw.transfers.length; j++) {
        var t = raw.transfers[j] || {};
        var amtT = Math.round(+t.amount || 0);
        var fromN = ensureP(t.from);
        var toN = ensureP(t.to);
        if (!t.id || !(amtT > 0) || !fromN || !toN || personKey(fromN) === personKey(toN)) continue;
        transfers.push({
          id: str(t.id, 16),
          from: fromN,
          to: toN,
          amount: amtT,
          date: t.date || t.createdAt || env.now(),
          note: str(t.note, 160),
          createdAt: t.createdAt || t.date || env.now(),
          by: str(t.by, 30)
        });
      }
    }

    var expenses = [];
    if (Array.isArray(raw.expenses)) {
      for (var m = 0; m < raw.expenses.length; m++) {
        var ex = raw.expenses[m] || {};
        var amtE = Math.round(+ex.amount || 0);
        var title = str(ex.title, 80);
        var paidBy = ensureP(ex.paidBy);
        if (!ex.id || !title || !(amtE > 0) || !paidBy) continue;
        expenses.push({
          id: str(ex.id, 16),
          title: title,
          category: str(ex.category, 32),
          amount: amtE,
          paidBy: paidBy,
          date: ex.date || ex.createdAt || env.now(),
          note: str(ex.note, 160),
          createdAt: ex.createdAt || ex.date || env.now(),
          by: str(ex.by, 30)
        });
      }
    }

    return {
      bookingHolder: bHolder,
      contributionHolder: cHolder,
      people: pList,
      transfers: transfers,
      expenses: expenses
    };
  }

  function saveAccountsState(st) {
    if (env.store.setAccounts) {
      env.store.setAccounts({
        bookingHolder: st.bookingHolder,
        contributionHolder: st.contributionHolder,
        people: st.people,
        transfers: st.transfers,
        expenses: st.expenses
      });
    }
  }

  function ensureStatePerson(st, name) {
    var clean = str(name, 40);
    if (!clean) return '';
    var k = personKey(clean);
    for (var i = 0; i < st.people.length; i++) {
      if (personKey(st.people[i].name) === k) return st.people[i].name;
    }
    st.people.push({ name: clean, adjustment: 0, note: '' });
    return clean;
  }

  function computeAccountsView(stOpt) {
    var st = stOpt || getAccountsState();
    var allOrders = env.store.listOrders();
    var feastTotal = 0, feastCount = 0, feastGuests = 0, feastLatestAt = '';
    var contribTotal = 0, contribCount = 0, contribLatestAt = '';
    for (var i = 0; i < allOrders.length; i++) {
      var o = allOrders[i];
      if (o.status !== 'paid') continue;
      var ts = o.paidAt || o.createdAt || '';
      if (+o.meals > 0) {
        feastCount++;
        feastGuests += +o.meals || 0;
        feastTotal += Math.max(0, (+o.amount || 0) - (+o.contribution || 0));
        if (ts > feastLatestAt) feastLatestAt = ts;
      }
      if (+o.contribution > 0) {
        contribCount++;
        contribTotal += +o.contribution || 0;
        if (ts > contribLatestAt) contribLatestAt = ts;
      }
    }

    var bkKey = personKey(st.bookingHolder);
    var ctKey = personKey(st.contributionHolder);
    var statsByKey = {};
    for (var p = 0; p < st.people.length; p++) {
      var per = st.people[p];
      var pk = personKey(per.name);
      statsByKey[pk] = {
        name: per.name,
        bookingIn: pk === bkKey ? feastTotal : 0,
        contribIn: pk === ctKey ? contribTotal : 0,
        collectionsIn: (pk === bkKey ? feastTotal : 0) + (pk === ctKey ? contribTotal : 0),
        isBookingHolder: pk === bkKey,
        isContributionHolder: pk === ctKey,
        transfersIn: 0,
        transfersOut: 0,
        transfersCount: 0,
        expensesPaid: 0,
        expensesCount: 0,
        adjustment: +per.adjustment || 0,
        note: per.note || '',
        balance: 0,
        canDelete: true
      };
    }

    var transfersTotal = 0;
    for (var ti = 0; ti < st.transfers.length; ti++) {
      var tr = st.transfers[ti];
      transfersTotal += tr.amount;
      var fk = personKey(tr.from), tk = personKey(tr.to);
      if (statsByKey[fk]) { statsByKey[fk].transfersOut += tr.amount; statsByKey[fk].transfersCount++; }
      if (statsByKey[tk]) { statsByKey[tk].transfersIn += tr.amount; statsByKey[tk].transfersCount++; }
    }

    var expensesTotal = 0;
    for (var ei = 0; ei < st.expenses.length; ei++) {
      var ex = st.expenses[ei];
      expensesTotal += ex.amount;
      var ek = personKey(ex.paidBy);
      if (statsByKey[ek]) { statsByKey[ek].expensesPaid += ex.amount; statsByKey[ek].expensesCount++; }
    }

    var peopleOut = [], adjustmentsTotal = 0;
    for (var k in statsByKey) {
      if (!Object.prototype.hasOwnProperty.call(statsByKey, k)) continue;
      var row = statsByKey[k];
      adjustmentsTotal += row.adjustment;
      row.balance = row.collectionsIn + row.transfersIn - row.transfersOut - row.expensesPaid + row.adjustment;
      row.canDelete = !row.isBookingHolder && !row.isContributionHolder && row.transfersCount === 0 && row.expensesCount === 0;
      peopleOut.push(row);
    }
    peopleOut.sort(function (a, b) {
      var za = a.balance === 0 ? 1 : 0, zb = b.balance === 0 ? 1 : 0;
      if (za !== zb) return za - zb;
      if (a.balance > 0 && b.balance > 0) return b.balance - a.balance;
      if (a.balance > 0 && b.balance < 0) return -1;
      if (a.balance < 0 && b.balance > 0) return 1;
      if (a.balance < 0 && b.balance < 0) return a.balance - b.balance;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

    var expensesSorted = st.expenses.slice().sort(function (a, b) {
      return (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '');
    });
    var transfersSorted = st.transfers.slice().sort(function (a, b) {
      return (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '');
    });

    return {
      bookingHolder: st.bookingHolder,
      contributionHolder: st.contributionHolder,
      totals: {
        feastTotal: feastTotal,
        feastCount: feastCount,
        feastGuests: feastGuests,
        contribTotal: contribTotal,
        contribCount: contribCount,
        collectedTotal: feastTotal + contribTotal,
        expensesTotal: expensesTotal,
        expensesCount: expensesSorted.length,
        transfersTotal: transfersTotal,
        transfersCount: transfersSorted.length,
        adjustmentsTotal: adjustmentsTotal,
        netBalance: feastTotal + contribTotal - expensesTotal + adjustmentsTotal
      },
      people: peopleOut,
      collections: [
        {
          id: 'COL-FEAST',
          kind: 'collection',
          subkind: 'feast',
          title: 'Sangamam Feast bookings',
          subtitle: feastCount + ' paid ' + (feastCount === 1 ? 'booking' : 'bookings') + (feastGuests ? ' · ' + feastGuests + ' ' + (feastGuests === 1 ? 'guest' : 'guests') : ''),
          amount: feastTotal,
          person: st.bookingHolder,
          date: feastLatestAt || env.now()
        },
        {
          id: 'COL-CONTRIB',
          kind: 'collection',
          subkind: 'contrib',
          title: 'Festival contributions',
          subtitle: contribCount + ' paid ' + (contribCount === 1 ? 'contribution' : 'contributions'),
          amount: contribTotal,
          person: st.contributionHolder,
          date: contribLatestAt || env.now()
        }
      ],
      expenses: expensesSorted,
      transfers: transfersSorted
    };
  }

  var actions = {
    config: function () {
      var out = { mealPrice: S.mealPrice, teenPrice: tp(), minContribution: S.minContribution, eventCode: S.eventCode, templates: getTemplates() };
      if (upi()) out.upiId = upi();
      if (buildId()) out.build = buildId();
      return out;
    },

    dashboardList: function (p) {
      requireKey(p && p.key, 'dashboard');
      var list = env.store.listOrders().filter(function (o) { return o.status !== 'cancelled'; });
      var logsByRef = {};
      var allLogs = env.store.listLog ? env.store.listLog() : [];
      for (var i = 0; i < allLogs.length; i++) {
        var e = allLogs[i];
        if (!e || !e.ref) continue;
        if (!logsByRef[e.ref]) logsByRef[e.ref] = [];
        logsByRef[e.ref].push({
          time: e.time || '',
          action: e.action || '',
          count: +e.count || 0,
          method: e.method || '',
          by: e.by || '',
          detail: e.detail || ''
        });
      }
      var out = {
        orders: list.map(function (o) { return dashboardOrder(o, logsByRef[o.ref] || []); }).reverse(),
        accounts: computeAccountsView(),
        mealPrice: S.mealPrice,
        teenPrice: tp(),
        fetchedAt: env.now()
      };
      if (buildId()) out.build = buildId();
      return out;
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
      var res = { orders: env.store.listOrders().map(adminOrder).reverse(), accounts: computeAccountsView(), nextTokenNo: info.nextTokenNo, nextCouponNo: info.nextCouponNo, templates: getTemplates(), dashInstalls: dashInstallSummary() };
      if (upi()) res.upiId = upi();
      if (buildId()) res.build = buildId();
      return res;
    },

    adminSetCollectionHolders: function (p) {
      requireKey(p.key, 'admin');
      var bh = str(p.bookingHolder, 40), ch = str(p.contributionHolder, 40);
      if (!bh) throw err('input', 'Enter who receives Feast bookings');
      if (!ch) throw err('input', 'Enter who receives Contributions');
      return env.withLock(function () {
        var st = getAccountsState();
        st.bookingHolder = ensureStatePerson(st, bh);
        st.contributionHolder = ensureStatePerson(st, ch);
        saveAccountsState(st);
        log({ ref: '', door: '' }, 'accounts:holders', 0, 'admin', p.by, 'Feast: ' + st.bookingHolder + ' · Contributions: ' + st.contributionHolder);
        return { accounts: computeAccountsView(st) };
      });
    },

    adminSavePerson: function (p) {
      requireKey(p.key, 'admin');
      var name = str(p.name, 40);
      if (!name) throw err('input', 'Enter a name');
      var orig = str(p.origName, 40);
      var adj = p.adjustment != null && p.adjustment !== '' ? Math.round(+p.adjustment) : 0;
      if (!isFinite(adj) || Math.abs(adj) > 10000000) throw err('input', 'Check the balance adjustment amount');
      var note = str(p.note, 160);
      return env.withLock(function () {
        var st = getAccountsState();
        var newKey = personKey(name);
        var origKey = orig ? personKey(orig) : '';
        if (!origKey) {
          for (var i = 0; i < st.people.length; i++) {
            if (personKey(st.people[i].name) === newKey) throw err('input', st.people[i].name + ' is already in the list');
          }
          st.people.push({ name: name, adjustment: adj, note: note });
          saveAccountsState(st);
          log({ ref: '', door: '' }, 'person:save', adj, 'admin', p.by, 'Added ' + name + (adj ? ' (adj Rs ' + adj + ')' : ''));
          return { accounts: computeAccountsView(st) };
        }
        var origIdx = -1, conflictIdx = -1;
        for (var j = 0; j < st.people.length; j++) {
          var pk = personKey(st.people[j].name);
          if (pk === origKey) origIdx = j;
          else if (pk === newKey) conflictIdx = j;
        }
        if (conflictIdx >= 0) throw err('input', st.people[conflictIdx].name + ' already exists — use a distinct name');
        if (origIdx >= 0) {
          st.people[origIdx].name = name;
          st.people[origIdx].adjustment = adj;
          st.people[origIdx].note = note;
        } else {
          st.people.push({ name: name, adjustment: adj, note: note });
        }
        if (personKey(st.bookingHolder) === origKey) st.bookingHolder = name;
        if (personKey(st.contributionHolder) === origKey) st.contributionHolder = name;
        for (var t = 0; t < st.transfers.length; t++) {
          if (personKey(st.transfers[t].from) === origKey) st.transfers[t].from = name;
          if (personKey(st.transfers[t].to) === origKey) st.transfers[t].to = name;
        }
        for (var e = 0; e < st.expenses.length; e++) {
          if (personKey(st.expenses[e].paidBy) === origKey) st.expenses[e].paidBy = name;
        }
        saveAccountsState(st);
        log({ ref: '', door: '' }, 'person:save', adj, 'admin', p.by, (origKey !== newKey ? orig + ' -> ' + name : 'Updated ' + name) + (adj ? ' (adj Rs ' + adj + ')' : ''));
        return { accounts: computeAccountsView(st) };
      });
    },

    adminDeletePerson: function (p) {
      requireKey(p.key, 'admin');
      var name = str(p.name, 40);
      var k = personKey(name);
      if (!k) throw err('input', 'Missing person name');
      return env.withLock(function () {
        var st = getAccountsState();
        if (personKey(st.bookingHolder) === k || personKey(st.contributionHolder) === k) {
          throw err('state', name + ' currently receives bookings or contributions. Change receiver first.');
        }
        for (var t = 0; t < st.transfers.length; t++) {
          if (personKey(st.transfers[t].from) === k || personKey(st.transfers[t].to) === k) {
            throw err('state', name + ' has transfer entries. Delete or edit those transfers first.');
          }
        }
        for (var e = 0; e < st.expenses.length; e++) {
          if (personKey(st.expenses[e].paidBy) === k) {
            throw err('state', name + ' has expense entries. Reassign or delete those expenses first.');
          }
        }
        st.people = st.people.filter(function (x) { return personKey(x.name) !== k; });
        saveAccountsState(st);
        log({ ref: '', door: '' }, 'person:delete', 0, 'admin', p.by, 'Removed ' + name);
        return { accounts: computeAccountsView(st) };
      });
    },

    adminSaveExpense: function (p) {
      requireKey(p.key, 'admin');
      var title = str(p.title, 80);
      if (!title) throw err('input', 'Enter what the expense was for');
      var amount = Math.round(+p.amount || 0);
      if (!isFinite(amount) || amount < 1 || amount > 10000000) throw err('input', 'Enter a valid expense amount');
      var paidByRaw = str(p.paidBy, 40);
      if (!paidByRaw) throw err('input', 'Enter or select who paid');
      var category = str(p.category, 32);
      var note = str(p.note, 160);
      var id = str(p.id, 16);
      return env.withLock(function () {
        var st = getAccountsState();
        var paidBy = ensureStatePerson(st, paidByRaw);
        if (id) {
          var found = null;
          for (var i = 0; i < st.expenses.length; i++) {
            if (st.expenses[i].id === id) { found = st.expenses[i]; break; }
          }
          if (!found) throw err('notfound', 'Expense not found');
          found.title = title;
          found.category = category;
          found.amount = amount;
          found.paidBy = paidBy;
          found.date = normalizeAcctDate(p.date, found.date);
          found.note = note;
          log({ ref: id, door: '' }, 'expense:edit', amount, 'admin', p.by, title + ' · Rs ' + amount + ' by ' + paidBy);
        } else {
          var newId = 'E' + randomCode(5);
          st.expenses.push({
            id: newId,
            title: title,
            category: category,
            amount: amount,
            paidBy: paidBy,
            date: normalizeAcctDate(p.date, ''),
            note: note,
            createdAt: env.now(),
            by: str(p.by, 30)
          });
          log({ ref: newId, door: '' }, 'expense:add', amount, 'admin', p.by, title + ' · Rs ' + amount + ' by ' + paidBy);
        }
        saveAccountsState(st);
        return { accounts: computeAccountsView(st) };
      });
    },

    adminDeleteExpense: function (p) {
      requireKey(p.key, 'admin');
      var id = str(p.id, 16);
      if (!id) throw err('input', 'Missing expense ID');
      return env.withLock(function () {
        var st = getAccountsState();
        var target = null;
        for (var i = 0; i < st.expenses.length; i++) {
          if (st.expenses[i].id === id) { target = st.expenses[i]; break; }
        }
        if (!target) throw err('notfound', 'Expense not found');
        st.expenses = st.expenses.filter(function (x) { return x.id !== id; });
        saveAccountsState(st);
        log({ ref: id, door: '' }, 'expense:delete', target.amount, 'admin', p.by, target.title + ' · Rs ' + target.amount + ' (' + target.paidBy + ')');
        return { accounts: computeAccountsView(st) };
      });
    },

    adminSaveTransfer: function (p) {
      requireKey(p.key, 'admin');
      var fromRaw = str(p.from, 40), toRaw = str(p.to, 40);
      if (!fromRaw) throw err('input', 'Select or enter who is transferring');
      if (!toRaw) throw err('input', 'Enter who is receiving the transfer');
      if (personKey(fromRaw) === personKey(toRaw)) throw err('input', 'From and To must be two different people');
      var amount = Math.round(+p.amount || 0);
      if (!isFinite(amount) || amount < 1 || amount > 10000000) throw err('input', 'Enter a valid transfer amount');
      var note = str(p.note, 160);
      var id = str(p.id, 16);
      return env.withLock(function () {
        var st = getAccountsState();
        var fromN = ensureStatePerson(st, fromRaw);
        var toN = ensureStatePerson(st, toRaw);
        if (id) {
          var found = null;
          for (var i = 0; i < st.transfers.length; i++) {
            if (st.transfers[i].id === id) { found = st.transfers[i]; break; }
          }
          if (!found) throw err('notfound', 'Transfer not found');
          found.from = fromN;
          found.to = toN;
          found.amount = amount;
          found.date = normalizeAcctDate(p.date, found.date);
          found.note = note;
          log({ ref: id, door: '' }, 'transfer:edit', amount, 'admin', p.by, fromN + ' -> ' + toN + ' · Rs ' + amount);
        } else {
          var newId = 'T' + randomCode(5);
          st.transfers.push({
            id: newId,
            from: fromN,
            to: toN,
            amount: amount,
            date: normalizeAcctDate(p.date, ''),
            note: note,
            createdAt: env.now(),
            by: str(p.by, 30)
          });
          log({ ref: newId, door: '' }, 'transfer:add', amount, 'admin', p.by, fromN + ' -> ' + toN + ' · Rs ' + amount);
        }
        saveAccountsState(st);
        return { accounts: computeAccountsView(st) };
      });
    },

    adminDeleteTransfer: function (p) {
      requireKey(p.key, 'admin');
      var id = str(p.id, 16);
      if (!id) throw err('input', 'Missing transfer ID');
      return env.withLock(function () {
        var st = getAccountsState();
        var target = null;
        for (var i = 0; i < st.transfers.length; i++) {
          if (st.transfers[i].id === id) { target = st.transfers[i]; break; }
        }
        if (!target) throw err('notfound', 'Transfer not found');
        st.transfers = st.transfers.filter(function (x) { return x.id !== id; });
        saveAccountsState(st);
        log({ ref: id, door: '' }, 'transfer:delete', target.amount, 'admin', p.by, target.from + ' -> ' + target.to + ' · Rs ' + target.amount);
        return { accounts: computeAccountsView(st) };
      });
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
        return { order: adminOrder(o), accounts: computeAccountsView(), nextTokenNo: info.nextTokenNo, nextCouponNo: info.nextCouponNo };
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
        return { order: adminOrder(o), accounts: computeAccountsView(), nextTokenNo: info.nextTokenNo, nextCouponNo: info.nextCouponNo };
      });
    },

    adminDeleteOrder: function (p) {
      requireKey(p.key, 'admin');
      return env.withLock(function () {
        var o = env.store.getOrder(str(p.ref, 8).toUpperCase());
        if (!o) throw err('notfound', 'Booking not found');
        env.store.deleteOrder(o.ref);
        return { deleted: o.ref, accounts: computeAccountsView() };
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
    adminMarkAllThanksSent: function (p) {
      requireKey(p.key, 'admin');
      var until = p && p.until ? String(p.until) : '';
      return env.withLock(function () {
        var now = env.now(), count = 0;
        var all = env.store.listOrders();
        for (var i = 0; i < all.length; i++) {
          var o = all[i];
          if (o.status !== 'paid' || !(+o.contribution > 0) || o.thanksSentAt) continue;
          var ts = o.paidAt || o.createdAt || '';
          if (until && ts && ts > until) continue;
          var markAt = o.paidAt || now;
          env.store.updateOrder(o.ref, { thanksSentAt: markAt });
          o.thanksSentAt = markAt;
          count++;
        }
        if (count > 0) {
          log({ ref: '', door: '' }, 'whatsapp:thanks', count, 'desk', p.by, 'Marked ' + count + ' paid contribution' + (count === 1 ? '' : 's') + ' as thank-you sent');
        }
        return { count: count, at: now };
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
