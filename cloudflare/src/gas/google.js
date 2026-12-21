// google.js — the Google services the server code (gas/*.js) calls, made in plain JavaScript so the same tested code runs
// outside Apps Script (Cloudflare Durable Object, and node tests). Spreadsheets are in-memory workbooks:
//   - the app spreadsheet ('APP': USERS, SETTINGS, ATTENDANCE, OUTPUT, MASTER DATA ...) and
//   - copies (mirrors) of the source spreadsheets (attendance, loading, plan ...), by their source id.
// A sheet's rows are loaded only when the code first touches them (opt.load). Every change marks the sheet dirty from the
// first changed row (opt.onChange), so the caller can store just that part. A change to a source spreadsheet is also handed
// to opt.onExternal (the caller sends it to the real Google Sheet later), with the rows it replaced, so a send can check
// that the real sheet still has them there.
// Same behaviour as the fakes the node harness (test/harness.js) used for the 154 checks.

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n, w) => String(n).padStart(w || 2, '0');

// date parts of d in a time zone (Intl), cached formatter per zone
const FMT = {};
function partsIn(d, tz) {
  if (!tz) return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
  const f = FMT[tz] || (FMT[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const o = {};
  for (const p of f.formatToParts(d)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}
export function formatDate(d, tz, pat) {
  const p = partsIn(d, tz);
  return pat.replace(/yyyy|MMM|MM|dd|HH|mm|ss|M|d/g, (t) => ({ yyyy: p.y, MMM: MON[p.m - 1], MM: pad(p.m), dd: pad(p.d), HH: pad(p.h), mm: pad(p.mi), ss: pad(p.s), M: p.m, d: p.d })[t]);
}

export function colNum(l) { let n = 0; for (let i = 0; i < l.length; i++) n = n * 26 + (l.charCodeAt(i) - 64); return n; }
const blank = (c) => c === '' || c === null || c === undefined;
function trimRows(rows) {
  rows = rows.map((r) => { let i = r.length; while (i > 0 && blank(r[i - 1])) i--; return r.slice(0, i); });
  while (rows.length && !rows[rows.length - 1].length) rows.pop();
  return rows;
}
const copyRows = (rows) => rows.map((r) => (r ? r.slice() : []));

// ---------- SHA-256 / HMAC (Utilities.computeHmacSha256Signature must answer at once, WebCrypto is async) ----------
const K256 = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
export function sha256(bytes) {
  const l = bytes.length, n = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(n);
  m.set(bytes); m[l] = 0x80;
  const bits = l * 8; for (let i = 0; i < 8; i++) m[n - 1 - i] = Math.floor(bits / 2 ** (8 * i)) & 0xff;
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), W = new Uint32Array(64);
  const rot = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = (m[o + 4 * i] << 24) | (m[o + 4 * i + 1] << 16) | (m[o + 4 * i + 2] << 8) | m[o + 4 * i + 3];
    for (let i = 16; i < 64; i++) { const a = W[i - 15], b = W[i - 2]; W[i] = (W[i - 16] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + W[i - 7] + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10))) >>> 0; }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + W[i]) >>> 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32); for (let i = 0; i < 8; i++) { out[4 * i] = H[i] >>> 24; out[4 * i + 1] = H[i] >>> 16; out[4 * i + 2] = H[i] >>> 8; out[4 * i + 3] = H[i]; }
  return out;
}
const te = new TextEncoder(), td = new TextDecoder();
const toBytes = (x) => (typeof x === 'string' ? te.encode(x) : x instanceof Uint8Array ? x : Uint8Array.from(x, (v) => v & 0xff));
export function hmacSha256(data, key) {
  let k = toBytes(key); if (k.length > 64) k = sha256(k);
  const ik = new Uint8Array(64), ok = new Uint8Array(64); ik.set(k); ok.set(k);
  for (let i = 0; i < 64; i++) { ik[i] ^= 0x36; ok[i] ^= 0x5c; }
  const d = toBytes(data), inner = new Uint8Array(64 + d.length); inner.set(ik); inner.set(d, 64);
  const h1 = sha256(inner), outer = new Uint8Array(96); outer.set(ok); outer.set(h1, 64);
  return sha256(outer);
}
const signed = (u8) => Array.from(u8, (b) => (b > 127 ? b - 256 : b));   // Apps Script byte arrays are signed
function b64(bytes, url) {
  const u8 = toBytes(bytes); let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  const out = btoa(s);
  return url ? out.replace(/\+/g, '-').replace(/\//g, '_') : out;
}
function unb64(s) { const t = atob(String(s).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(t, (c) => c.charCodeAt(0)); }

// ---------- workbook ----------
// opt: { tz, props: {k: v}, appId, load(ssId, name) -> { data, maxRows, maxCols, id } | null, names(ssId) -> [sheet names],
//        onChange(ssId, sheet, fromRow0), onExternal(op), cache: { get, put, remove } (optional, else in memory) }
export function createGoogle(opt = {}) {
  const tz = opt.tz === undefined ? 'Asia/Kolkata' : opt.tz;
  const appId = opt.appId || 'APP';
  const SSS = {};
  let USE = 0;
  const isExternal = (ssId) => ssId !== appId;

  function Sheet(ss, name, meta) {
    this.ss = ss; this.name = name;
    this._data = meta && meta.data ? meta.data : null;
    // the size of a sheet not read yet comes from the store (it used to be 2000 rows x 30 cols until the rows were
    // read — rows added to a sheet not read yet were then lost on the read: MASTER DATA could not grow, 21 Dec 2026)
    const size = !meta && opt.size ? opt.size(ss.id, name) : null;
    this.maxCols = (meta && meta.maxCols) || (size && size.maxCols) || 30; this.maxRows = (meta && meta.maxRows) || (size && size.maxRows) || 2000;
    this.id = (meta && meta.id) || (size && size.id) || Math.floor(Math.random() * 1e9);
    this._lazy = !(meta && meta.data);
  }
  Sheet.prototype = {
    get rows() {
      if (!this._data) {
        const got = this._lazy && opt.load ? opt.load(this.ss.id, this.name) : null;
        this._data = (got && got.data) || [];
        if (got) { if (got.maxCols) this.maxCols = got.maxCols; if (got.maxRows) this.maxRows = got.maxRows; if (got.id) this.id = got.id; }
        this._lazy = true;   // once known to the store, it can be dropped from memory and read again
        if (opt.onLoad) opt.onLoad(this);
      }
      this._used = ++USE;
      return this._data;
    },
    set data(v) { this._data = v; this._touch(0); },
    // rows for code outside this file that may edit them in place (tests): the whole sheet counts as changed
    get data() { const r = this.rows; this._touch(0); return r; },
    _touch(from) { if (opt.onChange) opt.onChange(this.ss.id, this, Math.max(0, from || 0)); },
    getName() { return this.name; }, setName(n) { this.name = n; this._touch(0); }, getSheetId() { return this.id; },
    getLastRow() { const d = this.rows; for (let i = d.length - 1; i >= 0; i--) { const r = d[i]; if (r && r.some((c) => !blank(c))) return i + 1; } return 0; },
    getLastColumn() { let m = 0; this.rows.forEach((r) => { if (!r) return; for (let j = r.length - 1; j >= 0; j--) if (!blank(r[j])) { m = Math.max(m, j + 1); break; } }); return m; },
    getMaxColumns() { return this.maxCols; }, getMaxRows() { return this.maxRows; },
    insertColumnsAfter(a, n) { void this.rows; this.maxCols += n; this._touch(0); }, insertRowsAfter(a, n) { const len = this.rows.length; this.maxRows += n; this._touch(len); },   // read first: a later read never takes the rows away
    setFrozenRows() {}, clear() { this._data = []; this._touch(0); },
    deleteRow(r) { this.rows.splice(r - 1, 1); this._touch(r - 1); },
    insertColumnBefore(c) { this.rows.forEach((r) => { if (r) r.splice(c - 1, 0, ''); }); this.maxCols++; this._touch(0); },
    getRange(a, b, c, d) {
      const sh = this; let r, col, nr, nc;
      if (typeof a === 'string') {
        const m = a.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/);
        r = +m[2]; col = colNum(m[1]); nc = m[3] ? colNum(m[3]) - col + 1 : 1; nr = m[4] ? +m[4] - r + 1 : (m[3] ? Math.max(1, sh.getLastRow() - r + 1) : 1);
      } else { r = a; col = b; nr = c || 1; nc = d || 1; }
      if (col + nc - 1 > sh.maxCols) throw new Error('Range out of bounds (cols ' + (col + nc - 1) + ' > ' + sh.maxCols + ') on ' + sh.name);
      const ext = isExternal(sh.ss.id);
      const before = (n) => (ext ? getVals(sh, r, col, n, nc) : null);
      const R = {
        setValues(v) {
          const old = before(v.length), full = ext ? getVals(sh, r, 1, v.length, Math.max(1, sh.getLastColumn())) : null;
          v.forEach((row, i) => { const rr = sh.rows[r - 1 + i] = sh.rows[r - 1 + i] || []; row.forEach((x, j) => { rr[col - 1 + j] = x; }); });
          sh._touch(r - 1);
          if (ext) external({ kind: 'values', ssId: sh.ss.id, sheet: sh.name, row: r, col, values: copyRows(v), old, full, input: 'USER_ENTERED' });
          return R;
        },
        setValue(x) { return R.setValues([[x]]); },
        setFormula(f) { return R.setValues([[f]]); },
        clearContent() {
          const old = before(nr);
          for (let i = 0; i < nr; i++) { const rr = sh.rows[r - 1 + i]; if (rr) for (let j = 0; j < nc; j++) rr[col - 1 + j] = ''; }
          sh._touch(r - 1);
          if (ext) external({ kind: 'values', ssId: sh.ss.id, sheet: sh.name, row: r, col, values: Array.from({ length: nr }, () => Array(nc).fill('')), old });
          return R;
        },
        getValue() { return R.getValues()[0][0]; },
        getValues() { return getVals(sh, r, col, nr, nc); },
        getDisplayValues() { return R.getValues().map((row) => row.map((v) => (v instanceof Date ? formatDate(v, tz, 'dd-MMM-yyyy') : String(v)))); },
        getFormulas() { return R.getValues().map((row) => row.map((v) => (typeof v === 'string' && v[0] === '=' ? v : ''))); },
        setFontWeight() { return R; }, setNumberFormat() { return R; },
      };
      return R;
    },
  };
  function getVals(sh, r, col, nr, nc) {
    const out = [], d = sh.rows;
    for (let i = 0; i < nr; i++) { const row = d[r - 1 + i] || [], o = []; for (let j = 0; j < nc; j++) { const v = row[col - 1 + j]; o.push(v === undefined || v === null ? '' : v); } out.push(o); }
    return out;
  }

  function Spreadsheet(id) {
    this.id = id; this.name = id; this._sheets = null;
  }
  Spreadsheet.prototype = {
    get sheets() {
      if (!this._sheets) this._sheets = (opt.names ? opt.names(this.id) || [] : []).map((n) => new Sheet(this, n));
      return this._sheets;
    },
    set sheets(v) { this._sheets = v; },
    getId() { return this.id; }, getName() { return this.name; }, getSheets() { return this.sheets.slice(); },
    getSheetByName(n) { const k = String(n).trim().toLowerCase(); return this.sheets.find((s) => s.name === n) || this.sheets.find((s) => s.name.trim().toLowerCase() === k) || null; },
    insertSheet(n) { const s = new Sheet(this, n, { data: [] }); this.sheets.push(s); s._touch(0); return s; },
    deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); if (opt.onDelete) opt.onDelete(this.id, s.name); },
    setActiveSheet() {}, moveActiveSheet() {},
  };
  function ssById(id) { if (!SSS[id]) SSS[id] = new Spreadsheet(id); return SSS[id]; }
  const APP = ssById(appId);

  function external(op) { if (opt.onExternal) opt.onExternal(op); }

  // "'Sheet'!A10:L" | "A1:B2"
  function parseRange(ss, a1) {
    let sheetName = null, cells = a1, m = a1.match(/^'((?:[^']|'')*)'!(.*)$/);
    if (m) { sheetName = m[1].replace(/''/g, "'"); cells = m[2]; } else if ((m = a1.match(/^([^!]+)!(.*)$/))) { sheetName = m[1]; cells = m[2]; } else if (ss.getSheetByName(a1)) { sheetName = a1; cells = ''; }
    const sh = sheetName ? ss.getSheetByName(sheetName) : ss.sheets[0];
    if (!sh) throw new Error('Unable to parse range: ' + a1);
    if (!cells) return { sh, c1: 1, r1: 1, c2: Math.max(1, sh.getLastColumn()), r2: null };
    const c = cells.match(/^([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/); if (!c) throw new Error('bad range ' + a1);
    const c1 = colNum(c[1]), r1 = c[2] ? +c[2] : 1, c2 = c[3] ? colNum(c[3]) : c1, r2 = c[4] ? +c[4] : (c[3] ? null : (c[2] ? r1 : null));
    return { sh, c1, r1, c2, r2 };
  }
  const shById = (ss, sid) => ss.sheets.find((s) => s.id === sid);

  const Values = {
    get(id, range, o) {
      const p = parseRange(ssById(id), range), r2 = p.r2 || p.sh.getLastRow(), out = [];
      for (let r = p.r1; r <= r2; r++) {
        const row = p.sh.rows[r - 1] || [], x = [];
        for (let c = p.c1; c <= p.c2; c++) { let v = row[c - 1]; if (v instanceof Date) v = (o && o.valueRenderOption === 'UNFORMATTED_VALUE') ? formatDate(v, tz, 'yyyy-MM-dd') : formatDate(v, tz, 'dd-MMM-yyyy'); x.push(v === undefined || v === null ? '' : v); }
        out.push(x);
      }
      return { range, values: trimRows(out) };
    },
    batchGet(id, o) { return { valueRanges: o.ranges.map((r) => Values.get(id, r, o)) }; },
    update(body, id, range, o) {
      const p = parseRange(ssById(id), range);
      if (p.r1 - 1 + body.values.length > p.sh.maxRows) throw new Error('Range (' + range + ') exceeds grid limits. Max rows: ' + p.sh.maxRows);
      const ext = isExternal(id), nc = Math.max(1, ...body.values.map((r) => r.length));
      const old = ext ? getVals(p.sh, p.r1, p.c1, body.values.length, nc) : null, full = ext ? getVals(p.sh, p.r1, 1, body.values.length, Math.max(1, p.sh.getLastColumn())) : null;
      body.values.forEach((row, i) => { const rr = p.sh.rows[p.r1 - 1 + i] = p.sh.rows[p.r1 - 1 + i] || []; row.forEach((v, j) => { if (v !== null) rr[p.c1 - 1 + j] = v; }); });
      p.sh._touch(p.r1 - 1);
      if (ext) external({ kind: 'values', ssId: id, sheet: p.sh.name, row: p.r1, col: p.c1, values: copyRows(body.values), old, full, input: (o && o.valueInputOption) || 'RAW' });
      return {};
    },
    batchUpdate(body, id) { (body.data || []).forEach((d) => Values.update({ values: d.values }, id, d.range, { valueInputOption: body.valueInputOption })); return {}; },
    batchClear(body, id) {
      (body.ranges || []).forEach((rg) => {
        const p = parseRange(ssById(id), rg), r2 = p.r2 || p.sh.getLastRow(); if (r2 < p.r1) return;
        const ext = isExternal(id), old = ext ? getVals(p.sh, p.r1, p.c1, r2 - p.r1 + 1, p.c2 - p.c1 + 1) : null;
        for (let x = p.r1; x <= r2; x++) { const row = p.sh.rows[x - 1]; if (row) for (let c = p.c1; c <= p.c2; c++) row[c - 1] = ''; }
        p.sh._touch(p.r1 - 1);
        if (ext) external({ kind: 'values', ssId: id, sheet: p.sh.name, row: p.r1, col: p.c1, values: old.map((r) => r.map(() => '')), old });
      });
      return {};
    },
    append(body, id, range, o) {
      const p = parseRange(ssById(id), range), r = p.sh.getLastRow() + 1;
      body.values.forEach((row, i) => { const rr = p.sh.rows[r - 1 + i] = []; row.forEach((v, j) => { rr[p.c1 - 1 + j] = v; }); });
      p.sh._touch(r - 1);
      if (isExternal(id)) external({ kind: 'append', ssId: id, sheet: p.sh.name, range, row: r, col: p.c1, values: copyRows(body.values), input: (o && o.valueInputOption) || 'RAW' });
      return {};
    },
  };
  const Sheets = {
    Spreadsheets: {
      get(id) {
        const ss = ssById(id);
        return { sheets: ss.sheets.map((s) => ({ properties: { title: s.name, sheetId: s.id, gridProperties: { rowCount: s.maxRows, columnCount: s.maxCols } }, data: [] })) };
      },
      batchUpdate(body, id) {
        const ss = ssById(id);
        (body.requests || []).forEach((q) => {
          if (q.appendDimension) {
            const sh = shById(ss, q.appendDimension.sheetId), len = sh.rows.length; sh.maxRows += q.appendDimension.length; sh._touch(len);
            if (isExternal(id)) external({ kind: 'appendRows', ssId: id, sheet: sh.name, length: q.appendDimension.length });
            return;
          }
          if (q.deleteDimension) {
            const g = q.deleteDimension.range, sh = shById(ss, g.sheetId);
            const old = isExternal(id) ? getVals(sh, g.startIndex + 1, 1, g.endIndex - g.startIndex, Math.max(1, sh.getLastColumn())) : null;
            for (let i = g.endIndex - 1; i >= g.startIndex; i--) sh.rows.splice(i, 1);
            sh._touch(g.startIndex);
            if (isExternal(id)) external({ kind: 'deleteRows', ssId: id, sheet: sh.name, start: g.startIndex, end: g.endIndex, old });
          }
        });
        return {};
      },
      Values,
    },
  };

  const mem = {};
  const cache = opt.cache || {
    get: (k) => { const e = mem[k]; if (!e) return null; if (e.t && e.t < Date.now()) { delete mem[k]; return null; } return e.v; },
    put: (k, v, ttl) => { mem[k] = { v: String(v), t: ttl ? Date.now() + ttl * 1000 : 0 }; },
    remove: (k) => { delete mem[k]; },
  };
  const scriptCache = {
    get: (k) => cache.get(k),
    put: (k, v, ttl) => cache.put(k, String(v), ttl || 600),
    putAll: (m, ttl) => { Object.keys(m).forEach((k) => cache.put(k, String(m[k]), ttl || 600)); },
    getAll: (ks) => { const o = {}; ks.forEach((k) => { const v = cache.get(k); if (v !== null && v !== undefined) o[k] = v; }); return o; },
    remove: (k) => cache.remove(k),
    removeAll: (ks) => ks.forEach((k) => cache.remove(k)),
  };
  const props = opt.props || {};

  const services = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => APP, openById: (id) => ssById(id), flush() {},
      getUi() { return { createMenu() { return { addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }; }, alert() {} }; },
    },
    Sheets,
    CacheService: { getScriptCache: () => scriptCache },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock() { return true; }, releaseLock() {} }) },   // one request at a time (Durable Object)
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); if (opt.onProp) opt.onProp(k, String(v)); }, deleteProperty: (k) => { delete props[k]; if (opt.onProp) opt.onProp(k, null); } }) },
    Session: { getScriptTimeZone: () => tz || 'Asia/Kolkata' },
    Utilities: {
      formatDate: (d, z, p) => formatDate(d, z || tz, p),
      getUuid: () => crypto.randomUUID(),
      sleep() {},
      newBlob: (x) => ({ getBytes: () => signed(toBytes(x)), getDataAsString: () => td.decode(toBytes(x)) }),
      computeHmacSha256Signature: (s, k) => signed(hmacSha256(s, k)),
      base64EncodeWebSafe: (b) => b64(b, true),
      base64Encode: (b) => b64(b, false),
      base64DecodeWebSafe: (s) => signed(unb64(s)),
      computeDigest: (alg, s) => signed(sha256(toBytes(s))),   // SHA_256 only (the code uses no other)
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
      base64Decode: (s) => signed(unb64(s)),
    },
    ContentService: { createTextOutput: (s) => ({ _s: s, setMimeType() { return this; }, getContent() { return this._s; } }), MimeType: { JSON: 'json' } },
    Logger: { log() {} },
    ScriptApp: { getProjectTriggers() { return []; }, newTrigger() { return { timeBased() { return this; }, after() { return this; }, everyMinutes() { return this; }, create() { return {}; } }; }, deleteTrigger() {} },
  };
  // sheets whose rows are in memory now (the caller drops the least used ones when memory gets full)
  function loadedSheets() { const out = []; Object.keys(SSS).forEach((id) => { const ss = SSS[id]; if (ss._sheets) ss._sheets.forEach((s) => { if (s._data) out.push(s); }); }); return out; }
  function unload(sh) { sh._data = null; sh._lazy = true; }   // only sheets already in the store
  // forget a spreadsheet's sheet list (the store got new sheets from a sync)
  function reset(ssId) { if (SSS[ssId]) SSS[ssId]._sheets = null; }
  return { services, ssById, APP, parseRange, props, loadedSheets, unload, reset };
}
