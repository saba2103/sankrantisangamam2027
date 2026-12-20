/* The feast booking and the contribution form, with the payment modal/sheet.
   Used on the feast's event page (index.html #event-feast), on /contribute (pay.html) and on /status.
   Needs config.js (window.PGL), vendor/qrcode.js and common.js (window.P).

   Booking.mount({root, bar, mode})
     root: where the form is drawn
     bar:  where the main button goes (the fixed bar at the bottom of the page)
     mode: 'feast' (plates + optional contribution) or 'contribute' (contribution only)
   Booking.openPaySheet(order, viewKey, opts)
     opens the mobile sheet (<720px) or desktop QR modal (>=720px) for a pending booking. */
(function () {
  const P = window.P, C = window.PGL;
  if (!P || !C) return;
  const { $, esc, rupees, api, upiLink, statusUrl, remember, toast, download, shareFile, isIOS } = P;

  const css = `
.bk{text-align:left;color:var(--ink,#262d26);font-family:var(--sans,Figtree,system-ui,sans-serif)}
.bk h3{font:500 21px/1.2 var(--serif,Lora,Georgia,serif);color:var(--olive,#304333);margin:0}
.bk .bk-sec{padding:22px 0;border-top:1px solid var(--line,#ebe5d9)}
.bk .bk-sec:first-child{border-top:0;padding-top:4px}
.bk .bk-muted{color:var(--muted,#5f6359);font-size:14.5px;line-height:1.45;margin:4px 0 0}
.bk .bk-f{display:grid;gap:6px;margin-top:14px}
.bk .bk-f label{font-weight:600;font-size:14.5px;color:var(--ink,#262d26)}
.bk input{width:100%;min-height:50px;padding:12px 14px;border:1.5px solid #e2d8c3;border-radius:12px;background:#fff;font:500 16px/1.2 var(--sans,Figtree,system-ui,sans-serif);color:var(--ink,#262d26);box-sizing:border-box}
.bk input:focus{outline:none;border-color:var(--terra,#a45e40);box-shadow:0 0 0 3px rgba(164,94,64,.15)}
.bk .bk-row{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:16px}
.bk .bk-row b{display:block;font-weight:600;font-size:15.5px}
.bk .bk-row span{display:block;color:var(--muted,#5f6359);font-size:14px;margin-top:2px}
.bk .bk-step{flex:none;display:flex;align-items:center;border:1.5px solid #e2d8c3;border-radius:12px;background:#fff;overflow:hidden}
.bk .bk-step button{width:44px;height:46px;border:0;background:none;font:500 22px/1 var(--sans,Figtree,system-ui,sans-serif);color:var(--olive,#304333);cursor:pointer}
.bk .bk-step button:disabled{opacity:.3;cursor:default}
.bk .bk-step output{min-width:34px;text-align:center;font:600 17px/1 var(--sans,Figtree,system-ui,sans-serif)}
.bk .bk-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.bk .bk-chip{min-height:42px;padding:0 16px;border-radius:99px;border:1.5px solid #e2d8c3;background:#fff;font:600 15px/1 var(--sans,Figtree,system-ui,sans-serif);color:var(--ink,#262d26);cursor:pointer}
.bk .bk-chip[aria-pressed=true]{background:var(--deep,#233a2d);border-color:var(--deep,#233a2d);color:#fff}
.bk .bk-total{display:flex;justify-content:space-between;align-items:baseline;padding:18px 0 4px;border-top:1px dashed #d8cbb0}
.bk .bk-total span{font-weight:600}
.bk .bk-total strong{font:500 30px/1 var(--serif,Lora,Georgia,serif);color:var(--olive,#304333)}
.bk .bk-err{color:#a3342a;font-weight:600;font-size:14.5px;min-height:1px;margin:6px 0 0}
.bk .bk-err:empty{display:none}
.bk [hidden]{display:none!important}

/* Payment dialog: phone card (<720px) and desktop QR modal (>=720px) */
.bk-ov{position:fixed;inset:0;z-index:1000;background:rgba(22,30,24,.58);display:flex;align-items:center;justify-content:center;padding:12px 14px;box-sizing:border-box;animation:bkFade .18s ease-out;-webkit-font-smoothing:antialiased}
.bk-ov[hidden]{display:none!important}
@keyframes bkFade{from{opacity:0}}
@keyframes bkPop{from{opacity:0;transform:translateY(14px) scale(.985)}}
.bk-md{position:relative;width:100%;max-width:420px;max-height:calc(100svh - 24px);box-sizing:border-box;background:#fdf8ec;color:#262d26;font:16.5px/1.6 Figtree,system-ui,sans-serif;border-radius:22px;box-shadow:0 24px 60px rgba(0,0,0,.35);display:flex;flex-direction:column;overflow:hidden;text-align:left;animation:bkPop .22s cubic-bezier(.2,.8,.2,1)}
.bk-md-hd{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:22px 20px 16px;border-bottom:1px solid #ebe5d9;flex:none}
.bk-md-hgroup{display:flex;flex-direction:column;min-width:0}
.bk-md-eyebrow{margin:0 0 6px;font:700 10px/1.4 Figtree,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#8a6b3c}
.bk-md-title{margin:0;font:420 28px/1.08 Lora,Georgia,serif;letter-spacing:-.01em;color:#304333;text-wrap:balance}
.bk-md-title em{font-style:italic;font-weight:inherit}
.bk-md-sub{margin:6px 0 0;font:500 14.5px/1.4 Figtree,sans-serif;color:#5f6359}
.bk-md-x{flex:none;align-self:flex-start;width:44px;height:44px;border-radius:50%;border:1px solid #ebe5d9;background:#fff;color:#304333;display:grid;place-items:center;cursor:pointer;padding:0;transition:background .15s}
.bk-md-x:hover{background:#f7f1e3}

.bk-md-mob{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
.bk-md-desk{display:none}
.bk-mob-qr{padding:18px 20px 14px}
.bk-qr-card{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:16px 16px 14px;background:#fff;border:1px solid #e7dcc6;border-radius:18px;text-align:center}
.bk-qr-card .bk-qr-svg{width:168px;height:168px;display:block}
.bk-qr-t1{margin:0;font:700 15px/1.35 Figtree,sans-serif;color:#262d26}
.bk-qr-t2{margin:2px 0 0;font:400 13px/1.4 Figtree,sans-serif;color:#5f6359}
.bk-qr-save{margin-top:2px;min-height:40px;padding:0 16px;border-radius:10px;border:1.5px solid #d8cbb0;background:#fdf8ec;color:#233a2d;font:600 14.5px/1.2 Figtree,sans-serif;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.bk-qr-save:hover{background:#f5ecd8;border-color:#c6b594}
.bk-qr-save[data-saved]{background:#ecf6ec;border-color:#b8d8b8;color:#2c5e2e}
.bk-qr-save svg{width:16px;height:16px;flex:none}
.bk-or{display:flex;align-items:center;gap:12px;margin:0 20px;color:#8a6b3c;font:600 13px/1 Figtree,sans-serif}
.bk-or::before,.bk-or::after{content:"";flex:1;height:1px;background:#e2d8c3}
.bk-md-ol{list-style:none;margin:0;padding:14px 20px 20px;display:flex;flex-direction:column;gap:18px}
.bk-md-li{display:grid;grid-template-columns:36px minmax(0,1fr);column-gap:14px;row-gap:10px}
.bk-md-li.tight{row-gap:2px}
.bk-md-num{width:36px;height:36px;border-radius:50%;background:#fde4b4;color:#304333;display:grid;place-items:center;font:700 16px/1 Figtree,sans-serif}
.bk-md-st{margin:0;align-self:center;font:500 20px/1.2 'DM Sans',Figtree,sans-serif;letter-spacing:-.005em;color:#304333}
.bk-md-p{grid-column:2;margin:0;font:400 15px/1.5 Figtree,sans-serif;color:#5f6359;text-wrap:balance}
.bk-md-p b,.bk-md-note b{font-weight:700;color:#304333}

.bk-upi-box{grid-column:2;display:flex;align-items:stretch;gap:10px;padding:0 0 0 14px;background:#fffcf6;border:1px solid #e7dcc6;border-radius:12px;height:46px;box-sizing:border-box;overflow:hidden}
.bk-upi-id{margin:0;flex:1;min-width:0;align-self:center;font:400 14px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;color:#262d26;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bk-upi-btn{flex:none;min-width:92px;padding:0 16px;border:0;border-radius:0;background:#233a2d;color:#fff;font:600 16px/1.2 Figtree,sans-serif;display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;transition:background .15s}
.bk-upi-btn:hover{background:#192b21}
.bk-upi-btn[data-copied]{background:#4a7a3d}

.bk-amt-card{grid-column:2;padding:14px 18px;background:#fff;border:1px solid #e7dcc6;border-radius:16px;display:flex;flex-direction:column;gap:8px}
.bk-amt-big{margin:0;font:500 50px/.95 Lora,Georgia,serif;letter-spacing:-.02em;color:#a45e40}
.bk-md-note{margin:4px 0 0;max-width:225px;font:400 14.5px/1.45 Figtree,sans-serif;color:#5f6359}

.bk-md-ft{flex:none;padding:14px 20px calc(20px + env(safe-area-inset-bottom));background:#fdf8ec;border-top:1px solid #ebe5d9;box-shadow:0 -10px 18px -14px rgba(60,40,20,.25);display:flex;flex-direction:column;align-items:center;gap:10px}
.bk-md-done{width:100%;min-height:54px;padding:12px 22px;border:0;border-radius:12px;background:#a45e40;color:#fff;font:600 17px/1.2 Figtree,sans-serif;cursor:pointer;transition:background .15s,opacity .15s}
.bk-md-done:hover:not(:disabled){background:#8f4c31}
.bk-md-done:disabled{opacity:.72;cursor:progress}
.bk-md-wa{margin:0;width:100%;box-sizing:border-box;display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:12px;border:1px solid #cfe3cf;background:#f1f8f1;font:600 13.5px/1.4 Figtree,sans-serif;color:#304333;text-align:left}
.bk-md-wa svg{flex:none}

@media(min-width:720px){
  .bk-ov{background:rgba(22,30,24,.55);padding:20px}
  .bk-md{width:680px;max-width:calc(100vw - 32px);max-height:calc(100svh - 32px);box-shadow:0 30px 70px rgba(0,0,0,.3)}
  .bk-md-hd{padding:30px 32px 20px}
  .bk-md-eyebrow{font-size:12px}
  .bk-md-title{font-size:30px;text-wrap:normal}
  .bk-md-mob{display:none}
  .bk-md-desk{flex:1 1 auto;min-height:0;overflow-y:auto;display:grid;grid-template-columns:236px minmax(0,1fr);column-gap:32px;padding:28px 32px 30px}
  .bk-qr-card{gap:14px;padding:22px 18px 20px;border-radius:20px}
  .bk-qr-card .bk-qr-svg{width:196px;height:196px}
  .bk-qr-t1{font-size:15.5px}
  .bk-qr-t2{font-size:13.5px}
  .bk-desk-r{display:flex;flex-direction:column;gap:18px;min-width:0}
  .bk-desk-r .bk-md-ol{padding:0;gap:18px}
  .bk-desk-r .bk-md-li{grid-template-columns:32px minmax(0,1fr);column-gap:12px;row-gap:8px}
  .bk-desk-r .bk-md-li.tight{row-gap:2px}
  .bk-desk-r .bk-md-num{width:32px;height:32px;font-size:15px}
  .bk-desk-r .bk-md-st{font-size:19px}
  .bk-desk-r .bk-md-p{font-size:14.5px;text-wrap:normal}
  .bk-amt-row{grid-column:2;display:flex;align-items:center;gap:16px;padding:12px 16px;background:#fff;border:1px solid #e7dcc6;border-radius:14px}
  .bk-amt-row .bk-amt-big{font-size:48px;line-height:1;flex:none}
  .bk-amt-row .bk-md-note{margin:0;max-width:none;font-size:13.5px;text-wrap:balance}
  .bk-desk-fb{display:flex;flex-direction:column;gap:8px;padding-top:14px;border-top:1px solid #ebe5d9}
  .bk-desk-fb-lbl{margin:0;font:600 13.5px/1.3 Figtree,sans-serif;color:#5f6359}
  .bk-desk-fb .bk-upi-box{grid-column:auto}
  .bk-desk-fb .bk-upi-id{font-size:14.5px}
  .bk-desk-fb .bk-upi-btn{font-size:15px}
  .bk-md-ft{padding:18px 32px 26px;gap:12px}
  .bk-md-wa{width:auto;border-radius:99px;line-height:1.35}
}
@media(prefers-reduced-motion:reduce){.bk-ov,.bk-md{animation:none}}
#toast{position:fixed;left:50%;bottom:calc(96px + env(safe-area-inset-bottom));transform:translate(-50%,30px);opacity:0;background:#233a2d;color:#fff;padding:12px 18px;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.28);font:600 15px/1.3 var(--sans,Figtree,system-ui,sans-serif);transition:.25s;z-index:1100;pointer-events:none;max-width:90vw}
#toast.show{opacity:1;transform:translate(-50%,0)}
`;

  const addCss = () => {
    if (!$('#bk-dmsans') && ![...document.querySelectorAll('link[href*="fonts.googleapis.com"]')].some(l => /DM\+Sans/.test(l.href))) {
      const l = document.createElement('link');
      l.id = 'bk-dmsans'; l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,500;9..40,600&display=swap';
      document.head.appendChild(l);
    }
    if ($('#bk-css')) return;
    const s = document.createElement('style'); s.id = 'bk-css'; s.textContent = css; document.head.appendChild(s);
  };

  const icoCopy = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
  const icoDownload = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5"/><path d="M4 17v1.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V17"/></svg>';
  const icoCheck = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const icoWaBubble = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4a7a3d" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 19.5l1.2-3.6A8 8 0 1 1 8.4 18.6z"/></svg>';
  const icoClose = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#304333" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  // Crisp vector UPI QR in #1f2a22 with a 2-module quiet zone so phone screenshots scan reliably
  function upiQrSvg(text, label) {
    if (typeof window.qrcode !== 'function') return '';
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!q.isDark(r, c)) { c++; continue; }
        let w = 1;
        while (c + w < n && q.isDark(r, c + w)) w++;
        d += `M${c} ${r}h${w}v1h-${w}z`;
        c += w;
      }
    }
    return `<svg class="bk-qr-svg" viewBox="-2 -2 ${n + 4} ${n + 4}" width="196" height="196" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#ffffff"/><path d="${d}" fill="#1f2a22"/></svg>`;
  }

  function rrBox(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Crisp integer-aligned PNG card so GPay / PhonePe / Paytm gallery scan works every time
  async function upiQrPngFile(o, link, summary) {
    try {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 150))]);
      }
    } catch (e) { }
    const W = 880, H = 1040, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const sans = 'Figtree, system-ui, sans-serif', serif = 'Lora, Georgia, serif', mono = 'ui-monospace, SFMono-Regular, Menlo, monospace';

    ctx.fillStyle = '#fdf8ec';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    rrBox(ctx, 52, 44, W - 104, H - 88, 36);
    ctx.fill();
    ctx.strokeStyle = '#e7dcc6';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#8a6b3c';
    ctx.font = `700 20px ${sans}`;
    ctx.fillText((C.eventTitle || 'Sankranti Sangamam 2027').toUpperCase(), W / 2, 108);

    ctx.fillStyle = '#304333';
    ctx.font = `600 60px ${serif}`;
    ctx.fillText(`Pay ${rupees(o.amount)}`, W / 2, 176);

    ctx.fillStyle = '#5f6359';
    ctx.font = `500 25px ${sans}`;
    ctx.fillText(summary, W / 2, 220, W - 160);

    const q = window.qrcode(0, 'M'); q.addData(link); q.make();
    const n = q.getModuleCount();
    const cell = Math.floor(560 / n);
    const qPx = cell * n;
    const qx = Math.round((W - qPx) / 2), qy = 264 + Math.round((560 - qPx) / 2);
    ctx.fillStyle = '#1f2a22';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (q.isDark(r, c)) ctx.fillRect(qx + c * cell, qy + r * cell, cell, cell);
      }
    }

    ctx.fillStyle = '#262d26';
    ctx.font = `600 24px ${mono}`;
    ctx.fillText(`UPI ID: ${C.upiId}`, W / 2, 888, W - 160);

    ctx.fillStyle = '#5f6359';
    ctx.font = `500 22px ${sans}`;
    ctx.fillText('Open from gallery in GPay, PhonePe or Paytm', W / 2, 932);

    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    const fname = `sankranti-upi-qr-${o.door}-${o.ref}.png`;
    let file = null;
    try { file = new File([blob], fname, { type: 'image/png' }); } catch (e) { }
    return { blob, file, fname };
  }

  let sheetCleanup = null;
  function closeSheet() { if (sheetCleanup) sheetCleanup(); }

  async function writeClip(t) {
    try { await navigator.clipboard.writeText(t); return true; }
    catch (e) {
      try {
        const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy'); ta.remove();
        return ok;
      } catch (_) { return false; }
    }
  }

  function openPaySheet(o, viewKey, opts = {}) {
    addCss();
    closeSheet();
    const { opener, root, onDone } = opts;
    const feast = +o.meals > 0;
    const amt = rupees(o.amount), link = upiLink(o);
    const eyebrow = feast ? 'The Sangamam feast' : 'Our festival fund';
    const titleHtml = feast ? 'One step closer <em>to the feast!</em>' : 'One step closer <em>to the celebration!</em>';
    const summary = [feast ? `${o.meals} plate${o.meals > 1 ? 's' : ''}` : '', o.contribution ? `${rupees(o.contribution)} contribution` : ''].filter(Boolean).join(' + ') + ` · Flat ${o.door}`;
    const stepPayTitle = feast ? 'Pay now, feast later' : 'Pay this amount';
    const qrSvg = upiQrSvg(link, `UPI QR code to pay ${amt} to ${C.upiId}`);
    const saveQrHtml = `<button type="button" class="bk-qr-save" data-save-qr>${icoDownload}<span>Save to gallery</span></button>`;
    const upiBoxHtml = `<div class="bk-upi-box"><p class="bk-upi-id">${esc(C.upiId)}</p><button type="button" class="bk-upi-btn" data-copy-upi>${icoCopy}<span>Copy</span></button></div>`;

    const ov = document.createElement('div');
    ov.className = 'bk-ov'; ov.id = 'bk-ov';
    ov.innerHTML = `
    <section class="bk-md" role="dialog" aria-modal="true" aria-labelledby="bk-sh-h">
      <header class="bk-md-hd">
        <div class="bk-md-hgroup">
          <p class="bk-md-eyebrow">${esc(eyebrow)}</p>
          <h2 class="bk-md-title" id="bk-sh-h">${titleHtml}</h2>
          <p class="bk-md-sub">${esc(summary)}</p>
        </div>
        <button type="button" class="bk-md-x" id="bk-sh-close" aria-label="Close">${icoClose}</button>
      </header>

      <div class="bk-md-mob">
        ${qrSvg ? `<div class="bk-mob-qr">
          <div class="bk-qr-card">
            ${qrSvg}
            <div>
              <p class="bk-qr-t1">Scan or screenshot to pay ${esc(amt)}</p>
              <p class="bk-qr-t2">Open from gallery in GPay, PhonePe or Paytm</p>
            </div>
            ${saveQrHtml}
          </div>
        </div>
        <div class="bk-or" role="separator"><span>or</span></div>` : ''}
        <ol class="bk-md-ol">
          <li class="bk-md-li">
            <span class="bk-md-num" aria-hidden="true">1</span>
            <p class="bk-md-st">Copy the UPI ID</p>
            ${upiBoxHtml}
          </li>
          <li class="bk-md-li tight">
            <span class="bk-md-num" aria-hidden="true">2</span>
            <p class="bk-md-st">Open any UPI app</p>
            <p class="bk-md-p">GPay, PhonePe, Paytm… you know what to do!</p>
          </li>
          <li class="bk-md-li">
            <span class="bk-md-num" aria-hidden="true">3</span>
            <p class="bk-md-st">${esc(stepPayTitle)}</p>
            <div class="bk-amt-card">
              <p class="bk-amt-big">${esc(amt)}</p>
              <p class="bk-md-note">Add <b id="bk-sh-flat">${esc(o.door)}</b> in the note so we can spot your payment.</p>
            </div>
          </li>
          <li class="bk-md-li tight">
            <span class="bk-md-num" aria-hidden="true">4</span>
            <p class="bk-md-st">Don’t leave us hanging!</p>
            <p class="bk-md-p">Come back and tap <b>“Yes, I’ve paid”</b>.</p>
          </li>
        </ol>
      </div>

      <div class="bk-md-desk">
        <div class="bk-qr-card">
          ${qrSvg}
          <div>
            <p class="bk-qr-t1">Scan with any UPI app</p>
            <p class="bk-qr-t2">GPay, PhonePe, Paytm and more</p>
          </div>
          ${qrSvg ? saveQrHtml : ''}
        </div>
        <div class="bk-desk-r">
          <ol class="bk-md-ol">
            <li class="bk-md-li tight">
              <span class="bk-md-num" aria-hidden="true">1</span>
              <p class="bk-md-st">Scan the QR with your phone</p>
              <p class="bk-md-p">Open any UPI app and tap Scan.</p>
            </li>
            <li class="bk-md-li">
              <span class="bk-md-num" aria-hidden="true">2</span>
              <p class="bk-md-st">${esc(stepPayTitle)}</p>
              <div class="bk-amt-row">
                <p class="bk-amt-big">${esc(amt)}</p>
                <p class="bk-md-note">Fills in for you, with <b>${esc(o.door)}</b> in the note.</p>
              </div>
            </li>
            <li class="bk-md-li tight">
              <span class="bk-md-num" aria-hidden="true">3</span>
              <p class="bk-md-st">Don’t leave us hanging!</p>
              <p class="bk-md-p">Come back and click <b>“Yes, I’ve paid”</b>.</p>
            </li>
          </ol>
          <div class="bk-desk-fb">
            <p class="bk-desk-fb-lbl">Can’t scan? Pay to this UPI ID</p>
            ${upiBoxHtml}
          </div>
        </div>
      </div>

      <footer class="bk-md-ft">
        <button type="button" class="bk-md-done" id="bk-sh-done">Yes, I’ve paid ${esc(amt)}</button>
        ${feast ? `<p class="bk-md-wa">${icoWaBubble}<span>Your feast coupon will arrive on WhatsApp after verification.</span></p>` : ''}
      </footer>
    </section>`;

    const htmlEl = document.documentElement, prevHtmlOv = htmlEl.style.overflow, prevBodyOv = document.body.style.overflow;
    htmlEl.style.overflow = 'hidden'; document.body.style.overflow = 'hidden';
    if (window.lenis && window.lenis.stop) window.lenis.stop();

    const onNav = () => { if (root && !root.isConnected) closeSheet(); };
    const onKey = e => { if (e.key === 'Escape') closeSheet(); };
    window.addEventListener('hashchange', onNav);
    window.addEventListener('popstate', onNav);
    document.addEventListener('keydown', onKey);

    sheetCleanup = () => {
      sheetCleanup = null;
      window.removeEventListener('hashchange', onNav);
      window.removeEventListener('popstate', onNav);
      document.removeEventListener('keydown', onKey);
      htmlEl.style.overflow = prevHtmlOv; document.body.style.overflow = prevBodyOv;
      if (window.lenis && window.lenis.start) window.lenis.start();
      ov.remove();
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };

    $('#bk-sh-close', ov).onclick = closeSheet;
    let qrFileProm = null;
    const saveBtns = [...ov.querySelectorAll('[data-save-qr]')];
    saveBtns.forEach(btn => {
      btn.onclick = async () => {
        if (!qrFileProm) qrFileProm = upiQrPngFile(o, link, summary);
        const { blob, file, fname } = await qrFileProm;
        if (isIOS && isIOS() && file && shareFile) {
          try {
            const shared = await shareFile(file, `UPI QR · ${amt} · Flat ${o.door}`);
            if (!shared) download(blob, fname);
          } catch (e) {
            if (e && e.name === 'AbortError') return;
            download(blob, fname);
          }
        } else {
          download(blob, fname);
        }
        saveBtns.forEach(b => {
          clearTimeout(b._t);
          b.setAttribute('data-saved', '');
          b.innerHTML = `${icoCheck}<span>Saved to gallery</span>`;
          b._t = setTimeout(() => {
            b.removeAttribute('data-saved');
            b.innerHTML = `${icoDownload}<span>Save to gallery</span>`;
          }, 2400);
        });
      };
    });
    const copyBtns = [...ov.querySelectorAll('[data-copy-upi]')];
    copyBtns.forEach(btn => {
      btn.onclick = async () => {
        await writeClip(C.upiId);
        copyBtns.forEach(b => {
          clearTimeout(b._t);
          b.setAttribute('data-copied', '');
          b.innerHTML = `${icoCheck}<span>Copied</span>`;
          b._t = setTimeout(() => {
            b.removeAttribute('data-copied');
            b.innerHTML = `${icoCopy}<span>Copy</span>`;
          }, 2200);
        });
      };
    });

    const doneBtn = $('#bk-sh-done', ov);
    doneBtn.onclick = async () => {
      if (doneBtn.disabled) return;
      if (onDone) return onDone(doneBtn);
      doneBtn.disabled = true; doneBtn.setAttribute('aria-busy', 'true'); doneBtn.textContent = 'One moment…';
      try { await api('saidPaid', { ref: o.ref, viewKey }); } catch (e) { }
      closeSheet();
      toast("Thanks! We've noted your payment.");
    };

    document.body.appendChild(ov);
    $('#bk-sh-close', ov).focus({ preventScroll: true });
  }

  function mount({ root, bar, mode = 'feast', onStep }) {
    addCss();
    const CONTRIB = mode === 'contribute';
    let meals = 0, teens = 0, kids = 0, contribution = 0, other = false, watching = 0, saved = null;
    root.classList.add('bk');
    bar.innerHTML = `<button class="btn primary" type="button" id="bk-go">${CONTRIB ? 'Contribute' : 'Continue to pay'}</button>`;
    const go = $('#bk-go', bar);

    const form = () => {
      root.innerHTML = `
      <form class="bk-form" novalidate>
        <div class="bk-sec">
          <h3>Your details</h3>
          <div class="bk-f"><label for="bk-door">Flat number</label><input id="bk-door" type="text" autocomplete="off" autocapitalize="characters" placeholder="e.g. A123"></div>
          <div class="bk-f"><label for="bk-name">Your name</label><input id="bk-name" type="text" autocomplete="name" placeholder="${CONTRIB ? 'Your name' : 'Name for the coupon'}"></div>
          <div class="bk-f"><label for="bk-phone">WhatsApp number</label><input id="bk-phone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="14" placeholder="10-digit mobile"></div>
        </div>
        ${CONTRIB ? '' : `<div class="bk-sec">
          <h3>How many plates?</h3>
          <div class="bk-row"><div><b>Adults (19 and up)</b><span><span class="bk-price"></span> each</span></div>
            <div class="bk-step"><button type="button" data-k="m" data-d="-1" aria-label="One less adult">−</button><output id="bk-m" aria-live="polite">0</output><button type="button" data-k="m" data-d="1" aria-label="One more adult">+</button></div></div>
          <div class="bk-row"><div><b>Ages 11 to 18</b><span><span class="bk-tprice"></span> each</span></div>
            <div class="bk-step"><button type="button" data-k="t" data-d="-1" aria-label="One less, ages 11 to 18">−</button><output id="bk-t" aria-live="polite">0</output><button type="button" data-k="t" data-d="1" aria-label="One more, ages 11 to 18">+</button></div></div>
          <div class="bk-row"><div><b>Kids 10 and under</b><span>Free. Count them so we save a seat.</span></div>
            <div class="bk-step"><button type="button" data-k="k" data-d="-1" aria-label="One less kid">−</button><output id="bk-k" aria-live="polite">0</output><button type="button" data-k="k" data-d="1" aria-label="One more kid">+</button></div></div>
        </div>`}
        <div class="bk-sec">
          <h3>${CONTRIB ? 'Choose an amount' : 'Add a festival contribution <span class="bk-muted" style="font:500 14px var(--sans,system-ui)">(optional)</span>'}</h3>
          <p class="bk-muted" id="bk-cp">${CONTRIB ? `Minimum ${rupees(C.minContribution)}. Give what feels right.` : "Helps pay for the Bhogi fire, Pongal, kids' activities, games, prizes and the DJ night."}</p>
          <div class="bk-chips" id="bk-chips"></div>
          <div class="bk-f" id="bk-other-w" hidden><label for="bk-other">Amount (₹)</label><input id="bk-other" type="number" inputmode="numeric" min="0" step="50"></div>
        </div>
        <div class="bk-total"><span>Total</span><strong id="bk-total">₹0</strong></div>
        <p class="bk-err" id="bk-err" role="alert"></p>
      </form>`;
      prices();
      chips(); total();
      $('#bk-chips', root).addEventListener('click', e => {
        const b = e.target.closest('.bk-chip'); if (!b) return;
        other = b.dataset.v === 'other';
        $('#bk-other-w', root).hidden = !other;
        contribution = other ? Math.max(0, Math.floor(+$('#bk-other', root).value || 0)) : +b.dataset.v;
        if (other) $('#bk-other', root).focus();
        chips(); total();
      });
      $('#bk-other', root).addEventListener('input', () => { contribution = Math.max(0, Math.floor(+$('#bk-other', root).value || 0)); total(); });
      root.querySelectorAll('.bk-step button').forEach(b => b.addEventListener('click', () => {
        const d = +b.dataset.d;
        const room = k => C.maxMeals - meals - teens - kids + k;
        if (b.dataset.k === 'm') meals = Math.max(0, Math.min(room(meals), meals + d));
        else if (b.dataset.k === 't') teens = Math.max(0, Math.min(room(teens), teens + d));
        else kids = Math.max(0, Math.min(room(kids), kids + d));
        total();
      }));
      $('.bk-form', root).addEventListener('input', () => { $('#bk-err', root).textContent = ''; });
      $('.bk-form', root).addEventListener('submit', e => { e.preventDefault(); submit(); });
      go.textContent = CONTRIB ? 'Contribute' : 'Continue to pay'; go.disabled = false;
      go.onclick = submit;
      onStep && onStep(1);
    };

    const $$ = s => [...root.querySelectorAll(s)];
    const teenPrice = () => C.teenPrice == null ? C.mealPrice : C.teenPrice;
    const prices = () => { $$('.bk-price').forEach(x => x.textContent = rupees(C.mealPrice)); $$('.bk-tprice').forEach(x => x.textContent = rupees(teenPrice())); };
    const chips = () => {
      $('#bk-chips', root).innerHTML = C.contributionChips.filter(v => !CONTRIB || v).map(v => `<button type="button" class="bk-chip" data-v="${v}" aria-pressed="${!other && contribution === v}">${v ? rupees(v) : 'None'}</button>`).join('')
        + `<button type="button" class="bk-chip" data-v="other" aria-pressed="${other}">Other</button>`;
    };
    const total = () => {
      const t = meals * C.mealPrice + teens * teenPrice() + contribution;
      if (!CONTRIB) { $('#bk-m', root).textContent = meals; $('#bk-t', root).textContent = teens; $('#bk-k', root).textContent = kids; }
      $('#bk-total', root).textContent = rupees(t);
      go.textContent = t ? `${CONTRIB ? 'Contribute' : 'Continue to pay'} ${rupees(t)}` : (CONTRIB ? 'Contribute' : 'Continue to pay');
      return t;
    };

    async function finishPaid(o, viewKey, btn) {
      if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); btn.textContent = 'One moment…'; }
      go.disabled = true; go.setAttribute('aria-busy', 'true'); go.textContent = 'One moment…';
      try { await api('saidPaid', { ref: o.ref, viewKey }); } catch (e) { }
      clearTimeout(watching);
      location.href = statusUrl(o.ref, viewKey);
    }

    const openSheet = (o, viewKey) => {
      watch(o.ref, viewKey);
      openPaySheet(o, viewKey, { opener: go, root, onDone: btn => finishPaid(o, viewKey, btn) });
    };

    async function submit() {
      const err = $('#bk-err', root); err.textContent = '';
      const door = $('#bk-door', root).value.trim(), name = $('#bk-name', root).value.trim(), phone = $('#bk-phone', root).value;
      const bad = (msg, el) => { err.textContent = msg; if (el) el.focus(); else err.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
      if (!door) return bad('Enter your flat number', $('#bk-door', root));
      if (name.length < 2) return bad('Enter your name', $('#bk-name', root));
      const cleanPhone = phone.replace(/[\s-]/g, '');
      if (!/^(\+?91|0)?[6-9]\d{9}$/.test(cleanPhone)) return bad('Enter your 10-digit WhatsApp number', $('#bk-phone', root));
      if (CONTRIB && !contribution) return bad('Choose an amount');
      if (!CONTRIB && !meals && !teens) return bad(kids ? 'Add at least one person aged 11 or up' : 'Add at least one plate');
      if (contribution && contribution < C.minContribution) return bad(`Minimum contribution is ${rupees(C.minContribution)}`);

      const sig = JSON.stringify([door.toUpperCase(), name, cleanPhone, CONTRIB ? 0 : meals, CONTRIB ? 0 : teens, CONTRIB ? 0 : kids, contribution]);
      if (saved && saved.sig === sig && saved.order.status === 'pending') {
        return openSheet(saved.order, saved.viewKey);
      }

      go.disabled = true; go.setAttribute('aria-busy', 'true'); go.textContent = 'Saving…';
      try {
        const r = await api('createOrder', { door, name, phone, meals: CONTRIB ? 0 : meals + teens + kids, teens: CONTRIB ? 0 : teens, kids: CONTRIB ? 0 : kids, contribution });
        if (r.upiId) C.upiId = r.upiId;
        saved = { sig, order: r.order, viewKey: r.viewKey };
        remember({ ref: r.order.ref, viewKey: r.viewKey, door: r.order.door, amount: r.order.amount, at: r.order.createdAt });
        go.disabled = false; go.removeAttribute('aria-busy'); total();
        openSheet(r.order, r.viewKey);
      } catch (x) { err.textContent = x.message; go.disabled = false; go.removeAttribute('aria-busy'); total(); }
    }

    // checks every few seconds while the modal is open, and moves to the coupon if the desk marks it paid
    function watch(ref, viewKey) {
      clearTimeout(watching);
      const started = Date.now();
      const tick = async () => {
        if (!root.isConnected) return;
        if (document.visibilityState === 'visible') {
          try { const r = await api('getOrder', { ref, viewKey }); if (r.order.status !== 'pending') return location.replace(statusUrl(ref, viewKey) + '&new=1'); } catch (e) { }
        }
        watching = setTimeout(tick, Date.now() - started < 15 * 60000 ? 4000 : 30000);
      };
      watching = setTimeout(tick, 4000);
    }

    form();
    // the server decides the prices (and UPI_ID when set in env vars): show its values
    api('config').then(c => { if (c.upiId) C.upiId = c.upiId; C.mealPrice = c.mealPrice; if (c.teenPrice != null) C.teenPrice = c.teenPrice; C.minContribution = c.minContribution; prices(); const cp = $('#bk-cp', root); if (cp && CONTRIB) cp.textContent = `Minimum ${rupees(C.minContribution)}. Give what feels right.`; if ($('#bk-total', root)) total(); }).catch(() => {});
    // a link back to a booking that isn't paid yet opens the pay sheet/modal directly
    const q = new URLSearchParams(location.search);
    if (q.get('ref') && q.get('k')) {
      api('getOrder', { ref: q.get('ref'), viewKey: q.get('k') }).then(r => {
        if (r.upiId) C.upiId = r.upiId;
        if (r.order.status === 'pending') {
          api('touchPay', { ref: r.order.ref, viewKey: q.get('k') }).catch(() => {});
          openSheet(r.order, q.get('k'));
        } else location.replace(statusUrl(r.order.ref, q.get('k')));
      }).catch(() => {});
    }
    return { destroy() { clearTimeout(watching); closeSheet(); } };
  }
  window.Booking = { mount, openPaySheet };
})();
