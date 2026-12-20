/* Shared helpers: API calls, UPI links, themed QR and coupon image. */
(function () {
  const C = window.PGL;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rupees = n => { n = Number(n || 0); return '₹' + n.toLocaleString('en-IN', n % 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {}); };
  // who is on a coupon beyond adults, e.g. " (1 aged 11–18, 2 kids free)"
  const mix = o => { const t = +o.teens || 0, k = +o.kids || 0, p = [t ? `${t} aged 11–18` : '', k ? `${k} kid${k > 1 ? 's' : ''} free` : ''].filter(Boolean); return p.length ? ` (${p.join(', ')})` : ''; };
  const TZ = { timeZone: 'Asia/Kolkata' };
  const time = iso => iso ? new Date(iso).toLocaleTimeString('en-IN', { ...TZ, hour: 'numeric', minute: '2-digit' }) : '';
  const dateTime = iso => iso ? new Date(iso).toLocaleString('en-IN', { ...TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';

  async function api(action, data = {}) {
    const url = C.apiUrl || '/api';
    let res;
    try {
      // text/plain keeps this a "simple" request, which Apps Script accepts cross-origin.
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, ...data }), redirect: 'follow' });
    } catch (e) { throw Object.assign(new Error('No connection. Check your internet and try again.'), { code: 'network' }); }
    let out;
    try { out = await res.json(); } catch (e) { throw Object.assign(new Error('The server sent a bad reply. Try again.'), { code: 'server' }); }
    if (!out.ok) throw Object.assign(new Error(out.error || 'Something went wrong'), { code: out.code });
    return out;
  }

  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isIOS || /Android|Mobile/i.test(ua);

  function upiParams(order) {
    return `pa=${encodeURIComponent(C.upiId)}&pn=${encodeURIComponent(C.payeeName)}&am=${Number(order.amount).toFixed(2)}&cu=INR&tn=${encodeURIComponent(order.note)}`;
  }
  const upiLink = o => 'upi://pay?' + upiParams(o);
  // iOS has no app chooser for upi://, so offer each app's own link as well.
  const iosApps = o => [['GPay', 'gpay://upi/pay?'], ['PhonePe', 'phonepe://pay?'], ['Paytm', 'paytmmp://pay?']].map(([n, p]) => [n, p + upiParams(o)]);

  const statusUrl = (ref, viewKey) => new URL(`status?ref=${encodeURIComponent(ref)}&k=${encodeURIComponent(viewKey)}`, location.href).href;

  // ---------- my bookings, kept on this phone ----------
  const MINE = 'pgl-mine';
  const mine = () => { try { return JSON.parse(localStorage.getItem(MINE)) || []; } catch (e) { return []; } };
  const remember = b => localStorage.setItem(MINE, JSON.stringify([b, ...mine().filter(x => x.ref !== b.ref)].slice(0, 20)));
  const forgetMine = refs => {
    if (!Array.isArray(refs) || !refs.length) return;
    const drop = new Set(refs.map(r => String(r || '').toUpperCase()));
    try { localStorage.setItem(MINE, JSON.stringify(mine().filter(x => !drop.has(String(x.ref || '').toUpperCase())))); } catch (e) { }
  };

  // ---------- themed QR ----------
  const COL = { olive: '#304333', deep: '#233a2d', terra: '#a45e40', gold: '#aa956b', cream: '#faf7f1', line: '#ebe5d9' };

  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

  function flower(ctx, cx, cy, r, petals, fill, center) {
    ctx.save(); ctx.translate(cx, cy); ctx.fillStyle = fill;
    for (let i = 0; i < petals; i++) {
      ctx.rotate(Math.PI * 2 / petals);
      ctx.beginPath(); ctx.ellipse(0, -r * 0.55, r * 0.22, r * 0.45, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = center; ctx.beginPath(); ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // Draws a scannable QR (error correction H) with dot modules, rounded
  // terracotta finder eyes and a small kolam flower in the middle.
  function drawQR(ctx, x, y, size, text) {
    const qr = qrcode(0, 'H'); qr.addData(text); qr.make();
    const n = qr.getModuleCount(), quiet = 3, cell = size / (n + quiet * 2), ox = x + quiet * cell, oy = y + quiet * cell;
    ctx.fillStyle = '#fff'; rr(ctx, x, y, size, size, cell * 2); ctx.fill();
    const eye = (r, c) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
    const hole = Math.round(n * 0.26) | 1, h0 = (n - hole) / 2; // centre emblem area, about 7% of the code
    const inHole = (r, c) => r >= h0 && r < h0 + hole && c >= h0 && c < h0 + hole;
    // Round dots that melt into their neighbours: looks hand-drawn, and the
    // solid runs keep it easy for phone cameras to read.
    const on = (r, c) => r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c) && !eye(r, c) && !inHole(r, c);
    ctx.fillStyle = COL.deep;
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (!on(r, c)) continue;
      const px = ox + c * cell, py = oy + r * cell;
      ctx.beginPath(); ctx.arc(px + cell / 2, py + cell / 2, cell * 0.5, 0, Math.PI * 2); ctx.fill();
      if (on(r, c + 1)) ctx.fillRect(px + cell / 2, py, cell, cell);
      if (on(r + 1, c)) ctx.fillRect(px, py + cell / 2, cell, cell);
    }
    [[0, 0], [0, n - 7], [n - 7, 0]].forEach(([r, c]) => {
      const ex = ox + c * cell, ey = oy + r * cell;
      ctx.fillStyle = COL.terra; rr(ctx, ex, ey, 7 * cell, 7 * cell, cell * 2.2); ctx.fill();
      ctx.fillStyle = '#fff'; rr(ctx, ex + cell, ey + cell, 5 * cell, 5 * cell, cell * 1.5); ctx.fill();
      ctx.fillStyle = COL.deep; rr(ctx, ex + 2 * cell, ey + 2 * cell, 3 * cell, 3 * cell, cell * 0.9); ctx.fill();
    });
    const cx = ox + n * cell / 2, cy = oy + n * cell / 2, R = hole * cell / 2;
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = COL.gold; ctx.lineWidth = cell * 0.35; ctx.beginPath(); ctx.arc(cx, cy, R * 0.92, 0, Math.PI * 2); ctx.stroke();
    flower(ctx, cx, cy, R * 0.8, 8, COL.terra, COL.gold);
  }

  function qrCanvas(text, size = 320) {
    const cv = document.createElement('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = cv.height = size * dpr; cv.style.width = cv.style.height = size + 'px';
    const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr); drawQR(ctx, 0, 0, size, text);
    return cv;
  }

  // ---------- coupon image (1080 x 1500, good for WhatsApp) ----------
  function kolamBorder(ctx, W, H, m) {
    const step = 36;
    ctx.save();
    for (let x = m; x <= W - m; x += step) for (const y of [m, H - m]) dot(x, y);
    for (let y = m + step; y < H - m; y += step) for (const x of [m, W - m]) dot(x, y);
    function dot(x, y) { ctx.fillStyle = COL.gold; ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill(); }
    ctx.strokeStyle = COL.terra; ctx.lineWidth = 3;
    for (let x = m; x < W - m; x += step) for (const y of [m, H - m]) loop(x + step / 2, y);
    for (let y = m; y < H - m; y += step) for (const x of [m, W - m]) loop(x, y + step / 2);
    function loop(x, y) { ctx.beginPath(); ctx.ellipse(x, y, step * 0.36, step * 0.22, Math.PI / 4, 0, Math.PI * 2); ctx.stroke(); }
    [[m, m], [W - m, m], [m, H - m], [W - m, H - m]].forEach(([x, y]) => flower(ctx, x, y, 34, 8, COL.terra, COL.gold));
    ctx.restore();
  }

  async function couponCanvas(o, token) {
    try { await Promise.all(['600 30px Figtree', '400 80px Lora', 'italic 400 40px Lora'].map(f => document.fonts.load(f))); } catch (e) { }
    const W = 1080, H = 1500, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), serif = 'Lora, Georgia, serif', sans = 'Figtree, system-ui, sans-serif';
    ctx.fillStyle = COL.cream; ctx.fillRect(0, 0, W, H);
    kolamBorder(ctx, W, H, 44);
    ctx.textAlign = 'center';
    ctx.fillStyle = COL.terra; ctx.font = `600 30px ${sans}`; ctx.fillText(C.eventTitle.toUpperCase().split('').join(' '), W / 2, 170);
    ctx.fillStyle = COL.olive; ctx.font = `400 92px ${serif}`; ctx.fillText('Feast coupon', W / 2, 270);
    ctx.fillStyle = '#5f6359'; ctx.font = `500 32px ${sans}`; ctx.fillText(C.mealDetail, W / 2, 325);
    const q = 600, qx = (W - q) / 2, qy = 370;
    ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(48,67,51,.12)'; ctx.shadowBlur = 30; rr(ctx, qx - 20, qy - 20, q + 40, q + 40, 36); ctx.fill(); ctx.shadowBlur = 0;
    drawQR(ctx, qx, qy, q, token);
    let y = qy + q + 110;
    ctx.fillStyle = COL.olive; ctx.font = `italic 400 64px ${serif}`;
    let name = o.name; while (ctx.measureText(name).width > W - 220 && name.length > 3) name = name.slice(0, -2) + '…';
    ctx.fillText(name, W / 2, y);
    y += 70; ctx.fillStyle = '#262d26'; ctx.font = `600 40px ${sans}`; ctx.fillText('Flat ' + o.door, W / 2, y);
    const pill = `${o.meals} MEAL${o.meals > 1 ? 'S' : ''}`; ctx.font = `700 44px ${sans}`;
    const pw = ctx.measureText(pill).width + 80; y += 50;
    ctx.fillStyle = COL.terra; rr(ctx, (W - pw) / 2, y, pw, 76, 38); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(pill, W / 2, y + 53);
    ctx.fillStyle = '#5f6359'; ctx.font = `500 28px ${sans}`;
    ctx.fillText(`Ref ${o.ref} · Show this at the dining entry`, W / 2, H - 100);
    return cv;
  }

  // Thank-you creative for contributions (no QR). Ancy's design can replace this.
  async function thanksCanvas(o) {
    try { await Promise.all(['600 30px Figtree', '400 80px Lora', 'italic 400 40px Lora'].map(f => document.fonts.load(f))); } catch (e) { }
    const W = 1080, H = 1350, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), serif = 'Lora, Georgia, serif', sans = 'Figtree, system-ui, sans-serif';
    ctx.fillStyle = COL.cream; ctx.fillRect(0, 0, W, H);
    kolamBorder(ctx, W, H, 44);
    ctx.textAlign = 'center';
    ctx.fillStyle = COL.terra; ctx.font = `600 30px ${sans}`; ctx.fillText(C.eventTitle.toUpperCase().split('').join(' '), W / 2, 180);
    flower(ctx, W / 2, 330, 90, 12, COL.terra, COL.gold);
    flower(ctx, W / 2, 330, 44, 8, COL.gold, COL.cream);
    ctx.fillStyle = COL.olive; ctx.font = `400 120px ${serif}`; ctx.fillText('Thank you', W / 2, 560);
    let name = o.name; ctx.font = `italic 400 72px ${serif}`;
    while (ctx.measureText(name).width > W - 220 && name.length > 3) name = name.slice(0, -2) + '…';
    ctx.fillText(name, W / 2, 670);
    ctx.fillStyle = '#262d26'; ctx.font = `600 40px ${sans}`; ctx.fillText('Flat ' + o.door, W / 2, 740);
    const pill = `${rupees(o.contribution)} CONTRIBUTION`; ctx.font = `700 44px ${sans}`;
    const pw = ctx.measureText(pill).width + 80;
    ctx.fillStyle = COL.terra; rr(ctx, (W - pw) / 2, 800, pw, 80, 40); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(pill, W / 2, 856);
    ctx.fillStyle = '#5f6359'; ctx.font = `500 34px ${sans}`;
    ['for lighting up the Bhogi fire, the Pongal pots,', 'the kids\' games, the prizes and the DJ night.'].forEach((l, i) => ctx.fillText(l, W / 2, 980 + i * 50));
    ctx.fillStyle = COL.olive; ctx.font = `italic 400 44px ${serif}`; ctx.fillText('Happy Pongal!', W / 2, 1160);
    return cv;
  }
  // Crisp UPI payment QR card (1080 x 1360) for sharing on WhatsApp from /admin → "Not received"
  async function payQrCanvas(o) {
    try { await Promise.all(['600 30px Figtree', '700 36px Figtree', '500 96px Lora'].map(f => document.fonts.load(f))); } catch (e) { }
    const W = 1080, H = 1360, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), serif = 'Lora, Georgia, serif', sans = 'Figtree, system-ui, sans-serif', mono = 'ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#fdf8ec'; ctx.fillRect(0, 0, W, H);
    kolamBorder(ctx, W, H, 42);
    ctx.textAlign = 'center';

    ctx.fillStyle = '#8a6b3c'; ctx.font = `700 26px ${sans}`;
    ctx.fillText(C.eventTitle.toUpperCase().split('').join(' '), W / 2, 146);

    ctx.fillStyle = COL.terra; ctx.font = `500 94px ${serif}`;
    ctx.fillText(`Pay ${rupees(o.amount)}`, W / 2, 246);

    ctx.fillStyle = COL.olive; ctx.font = `700 36px ${sans}`;
    let who = `${o.name} · Flat ${o.door}`;
    while (ctx.measureText(who).width > W - 180 && who.length > 8) {
      o = { ...o, name: o.name.slice(0, -2) + '…' };
      who = `${o.name} · Flat ${o.door}`;
    }
    ctx.fillText(who, W / 2, 310);

    const summary = [o.meals ? `${o.meals} feast plate${o.meals > 1 ? 's' : ''}` : '', o.contribution ? `${rupees(o.contribution)} contribution` : ''].filter(Boolean).join(' + ') + ` · Ref ${o.ref}`;
    ctx.fillStyle = '#5f6359'; ctx.font = `500 28px ${sans}`;
    ctx.fillText(summary, W / 2, 356);

    // White QR card with crisp integer-aligned square modules so GPay / PhonePe / Paytm gallery scan works every time
    const cw = 660, cx = (W - cw) / 2, cy = 400;
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(48,67,51,.10)'; ctx.shadowBlur = 28;
    rr(ctx, cx, cy, cw, cw, 38); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#e7dcc6'; ctx.lineWidth = 2.5;
    rr(ctx, cx, cy, cw, cw, 38); ctx.stroke();

    const qr = qrcode(0, 'M'); qr.addData(upiLink(o)); qr.make();
    const n = qr.getModuleCount();
    const cell = Math.floor(560 / n);
    const qPx = cell * n;
    const qx = Math.round((W - qPx) / 2), qy = Math.round(cy + (cw - qPx) / 2);
    ctx.fillStyle = '#1f2a22';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(qx + c * cell, qy + r * cell, cell, cell);
      }
    }

    ctx.fillStyle = '#262d26'; ctx.font = `700 30px ${sans}`;
    ctx.fillText('Scan or open from gallery in GPay, PhonePe or Paytm', W / 2, 1126);

    const meta = `UPI ID: ${C.upiId}${o.note ? '  ·  Note: ' + o.note : ''}`;
    ctx.font = `600 24px ${mono}`;
    const mw = Math.min(W - 150, ctx.measureText(meta).width + 64);
    ctx.fillStyle = '#efe7d6';
    rr(ctx, (W - mw) / 2, 1160, mw, 60, 18); ctx.fill();
    ctx.fillStyle = COL.olive;
    ctx.fillText(meta, W / 2, 1198, mw - 36);

    return cv;
  }

  async function payQrFile(o) {
    if (window.CouponArt && CouponArt.payQrFile) { try { return await CouponArt.payQrFile(o, upiLink(o), C.upiId); } catch (e) { console.warn('CouponArt', e); } }
    const cv = await payQrCanvas(o);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    return { cv, blob, file: new File([blob], `payment-qr-${o.door}-${o.ref}.png`, { type: 'image/png' }) };
  }

  // Ancy's Figma artwork (assets/coupon-art.js) when the page loads it; the older drawing stays as a fallback.
  // Feast coupons: variant 'photo-top' (first-time coupon, default) or 'qr-centre' (reminder coupon).
  // "Amount paid" on the coupon is the feast part only; a contribution paid together gets its own thank-you.
  async function thanksFile(o) {
    if (window.CouponArt) { try { return await CouponArt.thanksFile(o); } catch (e) { console.warn('CouponArt', e); } }
    const cv = await thanksCanvas(o);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    return { cv, blob, file: new File([blob], `thank-you-${o.door}-${o.ref}.png`, { type: 'image/png' }) };
  }
  async function couponFile(o, token, variant) {
    if (window.CouponArt) {
      try { return await CouponArt.couponFile({ ...o, amount: (+o.amount || 0) - (+o.contribution || 0) }, token, { variant: variant || 'photo-top' }); }
      catch (e) { console.warn('CouponArt', e); }
    }
    const cv = await couponCanvas(o, token);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    return { cv, blob, file: new File([blob], `lunch-coupon-${o.door}-${o.ref}.png`, { type: 'image/png' }) };
  }
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function shareFile(file, text) {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return true; }
    return false;
  }

  function toast(msg, kind) {
    let t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg; t.className = 'show ' + (kind || '');
    clearTimeout(t._h); t._h = setTimeout(() => t.className = '', 3200);
  }

  // Opens a chat with the committee's WhatsApp bot with "TICKET <ref>-<key>" typed in.
  const waTicketLink = (ref, viewKey) => C.whatsappBot ? `https://wa.me/${String(C.whatsappBot).replace(/\D/g, '')}?text=${encodeURIComponent(`Send my Sankranti lunch ticket 🎟️ ${ref}-${viewKey}`)}` : '';
  // "Your ticket comes on WhatsApp at +91 …  Wrong number? Change it"
  const fmtPhone = p => String(p || '').replace(/^91(\d{5})(\d{5})$/, '+91 $1 $2');
  function phoneBox(el, ref, viewKey, phone) {
    const show = () => {
      el.innerHTML = `<p>Your ticket will come to you on <b>WhatsApp at ${esc(fmtPhone(phone))}</b>. <a href="#" class="ph-edit">Wrong number? Change it</a></p>`;
      el.querySelector('.ph-edit').onclick = e => { e.preventDefault(); edit(); };
    };
    const edit = () => {
      el.innerHTML = `<div class="row"><input class="ph-in" type="tel" inputmode="numeric" maxlength="14" value="${esc(String(phone).replace(/^91/, ''))}" style="flex:1;min-width:0"><button class="btn primary small ph-save" type="button">Save</button></div><p class="err ph-err" role="alert"></p>`;
      el.querySelector('.ph-in').focus();
      el.querySelector('.ph-save').onclick = async () => {
        try { phone = (await api('updatePhone', { ref, viewKey, phone: el.querySelector('.ph-in').value })).phone; show(); toast('Number updated'); }
        catch (x) { el.querySelector('.ph-err').textContent = x.message; }
      };
    };
    show();
  }
  window.P = { mix, thanksFile, payQrCanvas, payQrFile, phoneBox, waTicketLink, C, $, $$, esc, rupees, time, dateTime, api, isIOS, isMobile, upiLink, iosApps, statusUrl, mine, remember, forgetMine, qrCanvas, drawQR, couponCanvas, couponFile, download, shareFile, toast };
})();
