// Live Google Sheet reader for /registrations (Sankranti Sangamam 2027 · Event sign-ups).
// Reads all activity tabs in parallel via Google Visualization JSON (headers=1) and normalises IST timestamps.

const DEFAULT_SHEET_ID = '1EDYh0vjCblbDBir7OMN97C17mnLKDSZdK-zyUT_0U58';

// Default tabs in festival schedule order (used if htmlview tab discovery is unavailable).
const KNOWN_TABS = [
  { name: 'Bhogi', gid: '1114717210' },
  { name: 'Pongal cook-off', gid: '745452991' },
  { name: 'Kids workshop', gid: '526757217' },
  { name: 'Uriadi', gid: '186787656' },
  { name: 'Harvest experience', gid: '2036867319' },
  { name: 'Rangoli', gid: '303330862' },
  { name: 'Kite challenge', gid: '88864513' },
  { name: 'Performers', gid: '1175159325' }
];

const pad2 = n => String(n).padStart(2, '0');

function parseSheetTimestamp(cell) {
  if (!cell) return { iso: '', raw: '' };
  const raw = String(cell.f != null ? cell.f : (cell.v != null ? cell.v : '')).trim();
  const v = String(cell.v != null ? cell.v : '').trim();
  // gviz Date(y, m0, d, H, M, S) values are in the spreadsheet's local timezone (Asia/Kolkata, +05:30).
  const dm = /^Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+),(\d+))?\)$/.exec(v);
  if (dm) {
    const [, y, m0, d, H = '0', M = '0', S = '0'] = dm;
    return {
      iso: `${y}-${pad2(+m0 + 1)}-${pad2(+d)}T${pad2(+H)}:${pad2(+M)}:${pad2(+S)}+05:30`,
      raw: raw || `${pad2(+m0 + 1)}/${pad2(+d)}/${y} ${pad2(+H)}:${pad2(+M)}:${pad2(+S)}`
    };
  }
  const fm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw);
  if (fm) {
    const [, mo, da, yr, H = '0', M = '0', S = '0'] = fm;
    return {
      iso: `${yr}-${pad2(+mo)}-${pad2(+da)}T${pad2(+H)}:${pad2(+M)}:${pad2(+S)}+05:30`,
      raw
    };
  }
  const t = Date.parse(raw);
  return { iso: Number.isFinite(t) ? new Date(t).toISOString() : '', raw };
}

function cellText(cell) {
  if (!cell) return '';
  let s = cell.f != null && String(cell.f).trim() !== '' ? String(cell.f) : (cell.v != null ? String(cell.v) : '');
  s = s.trim();
  if (s.startsWith("'") && /^[=+\-@]/.test(s.slice(1))) s = s.slice(1);
  return s;
}

function unescapeJsString(s) {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\(["'\\/bfnrt])/g, (_, c) => ({ '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[c] || c));
}

let tabsCache = { at: 0, sheetId: '', tabs: null };
const TABS_CACHE_MS = 5 * 60 * 1000;

async function discoverTabs(sheetId, fresh) {
  const now = Date.now();
  if (!fresh && tabsCache.tabs && tabsCache.sheetId === sheetId && now - tabsCache.at < TABS_CACHE_MS) {
    return tabsCache.tabs;
  }
  try {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/htmlview`, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; SankrantiSangamam/1.0)' }
    });
    if (!r.ok) return tabsCache.tabs || KNOWN_TABS;
    const html = await r.text();
    const re = /items\.push\(\{name:\s*"((?:[^"\\]|\\.)*)",\s*pageUrl:\s*"[^"]*gid=(\d+)"/g;
    const out = [];
    let m;
    while ((m = re.exec(html)) !== null) {
      out.push({ name: unescapeJsString(m[1]), gid: m[2] });
    }
    if (out.length) {
      tabsCache = { at: Date.now(), sheetId, tabs: out };
      return out;
    }
    return KNOWN_TABS;
  } catch (e) {
    return tabsCache.tabs || KNOWN_TABS;
  }
}

async function fetchTab(sheetId, tab) {
  const qs = tab.gid
    ? `tqx=out:json&headers=1&gid=${encodeURIComponent(tab.gid)}`
    : `tqx=out:json&headers=1&sheet=${encodeURIComponent(tab.name)}`;
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?${qs}`;
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; SankrantiSangamam/1.0)' } });
  if (!r.ok) throw new Error(`Sheet HTTP ${r.status} for ${tab.name}`);
  const txt = await r.text();
  const m = /setResponse\(([\s\S]*)\);\s*$/.exec(txt);
  if (!m) throw new Error(`Unexpected response format for ${tab.name}`);
  const payload = JSON.parse(m[1]);
  if (payload.status !== 'ok' || !payload.table) throw new Error(`Query failed for ${tab.name}`);

  const rawCols = payload.table.cols || [];
  const columns = rawCols.map((c, idx) => String(c.label || '').trim() || `Column ${idx + 1}`);
  const rows = [];
  const tableRows = payload.table.rows || [];

  for (let i = 0; i < tableRows.length; i++) {
    const cells = (tableRows[i] && tableRows[i].c) || [];
    let submittedAt = '', submittedRaw = '';
    const fields = {};
    let hasData = false;

    for (let c = 0; c < columns.length; c++) {
      const col = columns[c];
      const cell = cells[c];
      if (/^submitted\s*at$/i.test(col) || (c === 0 && rawCols[0] && /date/i.test(rawCols[0].type || ''))) {
        const ts = parseSheetTimestamp(cell);
        submittedAt = ts.iso;
        submittedRaw = ts.raw;
        continue;
      }
      if (/^column\s+\d+$/i.test(col) && !cellText(cell)) continue;
      const val = cellText(cell);
      if (val !== '') hasData = true;
      fields[col] = val;
    }

    if (hasData) {
      rows.push({
        rowNo: i + 2,
        submittedAt,
        submittedRaw,
        fields
      });
    }
  }

  return {
    sheet: tab.name,
    gid: tab.gid || '',
    columns: columns.filter(c => !/^submitted\s*at$/i.test(c) && !/^column\s+\d+$/i.test(c)),
    rows
  };
}

let cache = { at: 0, sheetId: '', data: null };
const CACHE_MS = 10000;

async function fetchRegistrations(opts = {}) {
  const sheetId = String(opts.sheetId || process.env.REGISTRATIONS_SHEET_ID || DEFAULT_SHEET_ID).trim();
  const now = Date.now();
  if (!opts.fresh && cache.data && cache.sheetId === sheetId && now - cache.at < CACHE_MS) {
    return cache.data;
  }

  const tabs = await discoverTabs(sheetId);
  const sheetsRaw = await Promise.all(tabs.map(t => fetchTab(sheetId, t)));
  // Feast bookings live in Upstash Redis (/dashboard), so skip the legacy empty "Feast" sheet tab unless it actually contains rows.
  const sheets = sheetsRaw.filter(s => !/^feast$/i.test(s.sheet) || s.rows.length > 0);

  const data = {
    ok: true,
    fetchedAt: new Date().toISOString(),
    sheets
  };
  cache = { at: Date.now(), sheetId, data };
  return data;
}

module.exports = { fetchRegistrations, DEFAULT_SHEET_ID };
