// do-core.js — what the Durable Object (app-do.js) does, without Cloudflare-only imports (node tests use it as is).
//   runtime()            the gas code on the store (gas/runtime.js), made once per Durable Object life
//   check()              which source spreadsheets the service account can open (sharing done right?)
//   copy(src)            first full copy of a spreadsheet's sheets from Google into the store
//   status()             what is in the store: sheets, rows, outbox
import { createRuntime } from './gas/runtime.js';
import { createStore, CHUNK } from './gas/store.js';
import { createSheetsApi, colLetter, a1 } from './google/sheets-api.js';
import { createOutbox, emptyRow, cellEq } from './sync/outbox.js';

// sheets of each source spreadsheet the gas code reads (gas/Import.js IMPORT_JOBS, CFG.FINAL_TARGETS, Target.js, Defects.js)
export const SOURCE_SHEETS = {
  ATT: [' karigar att_666', 'OT att', '117', 'Data'],
  STITCH117: ['FAC117-Stitching Output'],
  PACKING: ['Finishing_Res'],
  ENDLINE: ['Quality Endline data', 'Defect validation', 'Quality Final data', 'Quality Endline Defects', 'Quality Final Defects'],
  LOADING: ['loading_chalaan', 'Unloading_chalaan'],
  ALLORDER: ['All Orders'],
  PLAN: ['Making Plan Response for Production'],
  CUTTING: ['cutting data_R'],
  COST: ['Making Bulletin Data', 'Packing Bulletin Data'],
};
// the gas code reads the bulletin with dates as serial numbers (Target.js); everything else with dates as text
const DATES_AS = { COST: 'SERIAL_NUMBER' };
// app spreadsheet sheets the app uses (APP SUMMARY is worked out by overrides.js summaryAgg_, not copied)
export const APP_SHEETS = ['USERS', 'SETTINGS', 'ATTENDANCE', 'OUTPUT', 'MASTER DATA'];
// after the switch these are written back to the app spreadsheet (a copy to look at / to go back to Apps Script)
export const APP_EXPORT = ['USERS', 'SETTINGS', 'ATTENDANCE', 'OUTPUT'];
// always written to the app spreadsheet (users and settings are looked at there); ATTENDANCE / OUTPUT only with cfg:export
export const APP_EXPORT_ALWAYS = ['USERS', 'SETTINGS'];
export function exportDue(store) { return APP_EXPORT.some((n) => store.kvGet('export:' + n) !== null && (APP_EXPORT_ALWAYS.indexOf(n) >= 0 || store.kvGet('cfg:export') === 'on')); }
// saves that may write the main sheets: their last rows are read from Google first (others may have typed rows)
export const PRE_SYNC = {
  'att.save': ['ATT'], 'm.attUpd': ['ATT'], 'm.attSync': ['ATT'], 'manpower.save': ['ATT'], 'manpower.delete': ['ATT'], 'm.trDecide': ['ATT'],
  'm.trCreate': ['ATT'], 'm.reviewEdit': ['ATT', 'STITCH117'], 'm.reviewDecide': ['ATT', 'STITCH117'], 'm.outFix': ['ATT', 'STITCH117'],
  'm.outRedo': ['ATT', 'STITCH117'], 'm.warm': ['ATT', 'STITCH117'], 'review.send': ['ATT', 'STITCH117', 'ENDLINE', 'PACKING'],
  'review.decide': ['ATT', 'STITCH117', 'ENDLINE', 'PACKING'], 'att.send': ['ATT'], 'admin.importNow': ['ATT', 'STITCH117'], 'defects.add': ['ENDLINE'],
  'qa.approve': ['ENDLINE'],
};
const toSerial = (d) => (d.getTime() + IST_MS) / 86400000 + 25569;

const IST_MS = 5.5 * 3600000;
const looksDate = (s) => /^\d{1,4}[\/.-]\d{1,2}[\/.-]\d{1,4}/.test(s) || /^\d{1,2}[ -][A-Za-z]{3}/.test(s) || /^[A-Za-z]{3,9},? \d/.test(s) || /^\d{1,2}:\d{2}/.test(s);
// a date cell as SpreadsheetApp.getValues() gives it: a Date (serial days from 30 Dec 1899, sheet time zone IST)
export const serialToDate = (n) => new Date(Math.round((n - 25569) * 86400000 - IST_MS));

// a sheet by the name the code uses: exact, else ignoring case and outer spaces (as Google ranges do)
function findSheet(list, name) { const k = name.trim().toLowerCase(); return list.find((s) => s.title === name) || list.find((s) => s.title.trim().toLowerCase() === k) || null; }

export function createCore({ sql, txn, env, fetchImpl }) {
  const fetchFn = fetchImpl || ((...a) => fetch(...a));
  const store = createStore(sql);
  store.init();
  let rt = null, api = null;
  const sourceIds = () => { try { return JSON.parse(env.SOURCE_IDS || '{}'); } catch (e) { return {}; } };
  const sheetsApi = () => api || (api = createSheetsApi(env.GOOGLE_SA_KEY, { fetch: fetchImpl }));
  const appId = () => store.kvGet('cfg:app_sheet_id') || '';

  const isWrite = () => store.kvGet('cfg:mode') === 'write';
  // app sheets changed by a call: written back to the app spreadsheet later (from the first changed row)
  function onCommit(list) {
    if (!isWrite()) return;
    list.forEach((x) => {
      if (x.ss !== 'APP' || APP_EXPORT.indexOf(x.name) < 0) return;
      const cur = store.kvGet('export:' + x.name);
      if (cur === null || +cur > x.from) store.kvPut('export:' + x.name, String(x.from));
    });
  }
  // source sheets with changes still waiting to be sent: never read again from Google until sent (they would be lost)
  function pendingKeys() {
    const k = {};
    store.all("SELECT op FROM outbox WHERE state IN ('new', 'retry')").forEach((r) => { try { const o = JSON.parse(r.op); k[o.ssId + '|' + o.sheet] = 1; } catch (e) {} });
    return k;
  }
  // the rows Google gives, without the empty ones at the end — a formula's 0 on empty rows is not data (OT att, column J:
  // the copy went down to the last row of the sheet, so "the last 300 rows" were all empty ones; 22 Dec 2026)
  function trimEnd(rows) { let n = rows.length; while (n > 0 && emptyRow(rows[n - 1])) n--; return n === rows.length ? rows : rows.slice(0, n); }
  // a save made while Google was being read: what was read is older than the save, that sheet waits for the next round
  const opMark = () => (store.all('SELECT MAX(id) AS m FROM outbox')[0] || {}).m || 0;
  function savedSince(mark) {
    const k = pendingKeys();
    store.all('SELECT op FROM outbox WHERE id > ?', mark).forEach((r) => { try { const o = JSON.parse(r.op); k[o.ssId + '|' + o.sheet] = 1; } catch (e) {} });
    return k;
  }
  // sources that changed in Google since the last look: the gas numbers worked out from them are made again (srcChanged_)
  const changedSrc = new Set();
  function drainChanged() {
    const l = [...changedSrc]; changedSrc.clear();
    if (l.length) { try { runtime().run('srcChanged_', l); } catch (e) {} }
    return l;
  }
  function runtime() {
    if (rt && rt.state.broken) rt = null;   // a call could not be stored: start again from what is stored
    if (!rt) {
      rt = createRuntime({ sql, txn, sourceIds: sourceIds(), appId: 'APP', onCommit });
      // APP SUMMARY (overrides.js summaryAgg_): "01/10/2026" is month first only in a US-locale app spreadsheet
      rt.GAS.set('SUMMARY_DMY_', !/^en_US$/.test(store.kvGet('cfg:app_locale') || 'en_US'));
    }
    return rt;
  }
  function dropRuntime() { rt = null; }

  async function check() {
    const g = sheetsApi(), ids = sourceIds(), out = { email: '', sources: [] };
    out.email = g.email();
    const list = Object.keys(SOURCE_SHEETS).map((k) => [k, ids[k], SOURCE_SHEETS[k]]);
    if (appId()) list.push(['APP', appId(), APP_SHEETS.concat(['APP SUMMARY'])]);
    for (const [k, id, want] of list) {
      if (!id) { out.sources.push({ key: k, ok: false, error: 'id missing in SOURCE_IDS' }); continue; }
      try {
        const m = await g.meta(id), have = m.sheets.map((s) => s.title);
        out.sources.push({ key: k, ok: true, title: m.title, locale: m.locale, timeZone: m.timeZone, missing: want.filter((w) => !findSheet(m.sheets, w)) });
      } catch (e) { out.sources.push({ key: k, ok: false, error: String(e.message || e).slice(0, 200) }); }
    }
    return out;
  }

  // full copy of the wanted sheets of one spreadsheet (src: a SOURCE_IDS key, or 'APP')
  // sheet sizes / ids of a spreadsheet: asked again after 10 min (Google read quota: ~60 a minute for this account)
  const metaMem = {};
  async function metaOf(id, fresh) {
    const c = metaMem[id];
    if (!fresh && c && Date.now() - c.at < 600000) return c.m;
    const m = await sheetsApi().meta(id);
    metaMem[id] = { at: Date.now(), m };
    return m;
  }
  // the wanted sheets of one spreadsheet (src: a SOURCE_IDS key, or 'APP'; only: some of them) read from Google in one
  // request (app sheets: two, values + how they show, to find date cells), stored where they differ
  async function copy(src, only, freshMeta) {
    const g = sheetsApi(), isApp = src === 'APP', id = isApp ? appId() : sourceIds()[src];
    if (!id) throw new Error('No spreadsheet id for ' + src);
    if (isApp && isWrite()) return { src, sheets: [], changed: false, skipped: 'the app sheets live here now' };
    const pend = pendingKeys();
    const want = (isApp ? APP_SHEETS : SOURCE_SHEETS[src] || []).filter((n) => (!only || only.indexOf(n) >= 0) && !pend[id + '|' + n]);
    if (!want.length) return { src, sheets: [], changed: false, skipped: 'changes waiting to be sent' };
    const mark = opMark(), m = await metaOf(id, freshMeta), done = [];
    let anyChange = false;
    const list = [];
    for (const name of want) {
      const sp = findSheet(m.sheets, name);
      if (!sp) done.push({ sheet: name, error: 'not in the spreadsheet' });
      else list.push({ name, sp, range: "'" + sp.title.replace(/'/g, "''") + "'!A1:" + colLetter(Math.max(1, sp.cols)) });   // stored under the name the code uses
    }
    if (list.length) {
      let all;
      if (isApp) {
        // date cells as Dates (what SpreadsheetApp gives the code): serial number + a date-looking display text
        const raw = await g.batchGet(id, list.map((x) => x.range), { render: 'UNFORMATTED_VALUE', dates: 'SERIAL_NUMBER' });
        const withDates = list.map((x, i) => i).filter((i) => list[i].name !== 'MASTER DATA');
        const shownL = withDates.length ? await g.batchGet(id, withDates.map((i) => list[i].range), { render: 'FORMATTED_VALUE' }) : [];
        const shown = {}; withDates.forEach((i, k) => { shown[i] = shownL[k]; });
        all = raw.map((rows, i) => (shown[i] ? rows.map((r, a) => r.map((v, b) => (typeof v === 'number' && shown[i][a] && typeof shown[i][a][b] === 'string' && looksDate(shown[i][a][b].trim()) ? serialToDate(v) : v))) : rows));
      } else {
        all = await g.batchGet(id, list.map((x) => x.range), { render: 'UNFORMATTED_VALUE', dates: DATES_AS[src] || 'FORMATTED_STRING' });
      }
      const sid = isApp ? 'APP' : id, busy = isApp ? {} : savedSince(mark);
      list.forEach((x, i) => {
        if (busy[id + '|' + x.name]) { done.push({ sheet: x.name, skipped: 'saved meanwhile' }); all[i] = null; return; }
        const rows = isApp ? all[i] || [] : trimEnd(all[i] || []);
        let changed = 0;
        txn(() => { changed = store.replaceRows(sid, x.name, rows, { maxRows: x.sp.rows, maxCols: x.sp.cols, sid: x.sp.sheetId, ord: x.sp.index }); });
        if (changed) {
          anyChange = true; if (!isApp) changedSrc.add(src);
          // a source sheet changed: only that sheet is read again by the code (its caches stay, refreshed on their own
          // time like in Apps Script) — dropping everything made the next screen build every cache again (~15 s)
          if (rt && !isApp) { const sh = rt.GG.ssById(sid).getSheetByName(x.name); if (sh && sh._data) rt.GG.unload(sh); }
        }
        done.push({ sheet: x.name, rows: rows.length, cols: x.sp.cols, changed });
        all[i] = null;
      });
    }
    if (isApp && m.locale) store.kvPut('cfg:app_locale', m.locale);   // DATEVALUE of the APP SUMMARY formulas follows it
    if (anyChange && isApp) {   // app sheets from Google (before the switch only): everything again, caches too (not request ids)
      dropRuntime();
      store.run("DELETE FROM kv WHERE k >= 'c:' AND k < 'c;' AND k NOT LIKE 'c:rid:%' AND k NOT LIKE 'c:tok:%'");
    }
    store.kvPut('copy:' + src, JSON.stringify({ at: Date.now(), sheets: done }));
    return { src, title: m.title, sheets: done, changed: anyChange };
  }

  // after a save that went to Apps Script: the sheets a save can change, read again (MASTER DATA only after an import)
  async function refreshAfterSave(withMaster) {
    const out = [];
    for (const [src, only] of [['APP', withMaster ? null : APP_SHEETS.filter((n) => n !== 'MASTER DATA')], ['ATT', null], ['ENDLINE', ['Quality Endline data']], ['PACKING', null], ['STITCH117', null]]) {
      try { const r = await copy(src, only); out.push(src + (r.changed ? ' changed' : '')); } catch (e) { out.push(src + ' ERROR ' + String(e.message || e).slice(0, 120)); }
    }
    store.kvPut('sync:aftersave', JSON.stringify({ at: new Date().toISOString(), done: out }));
    return out;
  }
  // every source + the app sheets again (only changed parts are written); one source failing does not stop the others
  // write mode, every 5 min: small sheets whole (loading, orders, plan, bulletin: edited anywhere), the big ones only
  // their last 300 rows (new rows), and one big one whole in turn (edits higher up; each about every 40 min)
  const SMALL = ['LOADING', 'ALLORDER', 'PLAN', 'COST', 'STITCH117'], BIG = ['ATT', 'PACKING', 'ENDLINE', 'CUTTING'];
  async function refreshAll() {
    const t = Date.now(), out = [];
    if (isWrite()) {
      const turn = +(store.kvGet('sync:turn') || 0), whole = BIG[turn % BIG.length];
      store.kvPut('sync:turn', String(turn + 1));
      for (const k of SMALL.concat([whole])) {
        if (!sourceIds()[k]) continue;
        try { const r = await copy(k); out.push(k + (r.changed ? ' changed' : '')); } catch (e) { out.push(k + ' ERROR ' + String(e.message || e).slice(0, 120)); }
      }
      try { (await tailSync(BIG.filter((k) => k !== whole), 300, true)).forEach((x) => { if (/changed/.test(x)) out.push('tail ' + x); }); } catch (e) { out.push('tail ERROR ' + String(e.message || e).slice(0, 120)); }
      const res = { at: new Date().toISOString(), ms: Date.now() - t, whole, done: out };
      store.kvPut('sync:last', JSON.stringify(res));
      return res;
    }
    for (const k of Object.keys(SOURCE_SHEETS).concat(appId() ? ['APP'] : [])) {
      if (!sourceIds()[k] && k !== 'APP') continue;
      try { const r = await copy(k); out.push(k + (r.changed ? ' changed' : '')); } catch (e) { out.push(k + ' ERROR ' + String(e.message || e).slice(0, 120)); }
    }
    const res = { at: new Date().toISOString(), ms: Date.now() - t, done: out };
    store.kvPut('sync:last', JSON.stringify(res));
    return res;
  }

  // the last `n` rows of some source sheets read again from Google (before a save that writes there; after a send)
  const tailAt = {};
  async function tailSync(srcs, n, force) {
    const g = sheetsApi(), ids = sourceIds(), pend = pendingKeys(), out = [];
    for (const src of srcs) {
      const id = ids[src]; if (!id) continue;
      if (!force && tailAt[src] && Date.now() - tailAt[src] < 5000) continue;   // just read
      const mark = opMark(), m = await metaOf(id), list = [];
      for (const name of SOURCE_SHEETS[src] || []) {
        if (pend[id + '|' + name]) continue;
        const sp = findSheet(m.sheets, name), cur = store.meta(id, name); if (!sp || !cur) continue;
        const from0 = Math.max(0, (cur.nrows || 0) - (n || 300));
        list.push({ name, sp, from0, range: "'" + sp.title.replace(/'/g, "''") + "'!A" + (from0 + 1) + ':' + colLetter(Math.max(1, sp.cols)) });
      }
      if (!list.length) continue;
      const got = await g.batchGet(id, list.map((x) => x.range), { render: 'UNFORMATTED_VALUE', dates: DATES_AS[src] || 'FORMATTED_STRING' });
      tailAt[src] = Date.now();
      const busy = savedSince(mark), whole = [];
      list.forEach((x, i) => {
        if (busy[id + '|' + x.name]) { out.push(src + '/' + x.name + ' saved meanwhile'); return; }
        const rows = trimEnd(got[i] || []);
        // nothing left there: many rows were deleted (or the copy went too far down) — that sheet is read whole
        if (!rows.length && x.from0 > 0) { whole.push(x.name); return; }
        // the first row read is not the one kept there: rows were added / deleted higher up, everything moved
        if (x.from0 > 0) {
          const was = (store.chunkRows(id, x.name, Math.floor(x.from0 / CHUNK)) || [])[x.from0 % CHUNK] || [], now = rows[0] || [];
          for (let c = Math.max(was.length, now.length) - 1; c >= 0; c--) if (!cellEq(was[c], now[c])) { whole.push(x.name); return; }
        }
        let w = 0; txn(() => { w = store.replaceFrom(id, x.name, x.from0, rows, { maxRows: x.sp.rows, maxCols: x.sp.cols }); });
        if (w) changedSrc.add(src);
        if (w && rt) { const sh = rt.GG.ssById(id).getSheetByName(x.name); if (sh && sh._data) rt.GG.unload(sh); }
        out.push(src + '/' + x.name + (w ? ' changed' : ''));
      });
      if (whole.length) { const r = await copy(src, whole); r.sheets.forEach((s) => out.push(src + '/' + s.sheet + ' whole' + (s.changed ? ' changed' : ''))); }
    }
    return out;
  }
  // the app sheets changed here, written to the app spreadsheet (values only; dates as date numbers)
  async function exportApp(only) {
    const g = sheetsApi(), id = appId(), out = [];
    if (!id) return out;
    for (const name of only || APP_EXPORT) {
      const from = store.kvGet('export:' + name); if (from === null) continue;
      const got = store.load('APP', name); if (!got) { store.kvDel('export:' + name); continue; }
      const rows = got.data; let n = rows.length; while (n > 0 && !rows[n - 1]) n--;
      const f0 = Math.min(+from, n), w = Math.max(1, ...rows.slice(f0, n).map((r) => (r || []).length));
      const prevN = +(store.kvGet('exportn:' + name) || (store.meta('APP', name) || {}).nrows || n);
      const val = (v) => (v instanceof Date ? toSerial(v) : v === undefined || v === null ? '' : v);
      const body = rows.slice(f0, n).map((r) => { const o = []; for (let j = 0; j < w; j++) o.push(val((r || [])[j])); return o; });
      for (let k = n; k < prevN; k++) body.push(Array(w).fill(''));   // rows the sheet had beyond the end: emptied
      if (body.length) await g.update(id, a1(name, f0 + 1, 1, f0 + body.length, w), body, 'RAW');
      store.kvPut('exportn:' + name, String(n)); store.kvDel('export:' + name);
      out.push(name + ' rows ' + (f0 + 1) + '-' + (f0 + body.length));
    }
    return out;
  }
  // send what is waiting to the main sheets, then the app sheets; the sheets sent to are read again from Google after
  async function flushAll() {
    const logs = [], ids = sourceIds(), srcOf = {}; Object.keys(ids).forEach((k) => { srcOf[ids[k]] = k; });
    const ob = createOutbox({ store, api: sheetsApi(), log: (m) => logs.push(m) });
    const r = await ob.flush(40);
    const srcs = [...new Set(r.touched.map((t) => srcOf[t.ssId]).filter(Boolean))];
    let tail = []; try { if (srcs.length) tail = await tailSync(srcs, 300, true); } catch (e) { logs.push('tail ' + e.message); }
    // the app spreadsheet copy is off (user, 11 Dec 2026: data goes only to the main sheets); what changed is still
    // remembered, so /admin/export can fill the app spreadsheet in one go (going back to Apps Script)
    // app spreadsheet: users + settings always (11 Dec 2026, user: users added in the app must show in the sheet);
    // attendance / output only when switched on (/admin/exportmode) — they go to the main sheets
    let ex = []; try { if (isWrite()) ex = await exportApp(store.kvGet('cfg:export') === 'on' ? APP_EXPORT : APP_EXPORT_ALWAYS); } catch (e) { logs.push('export ' + e.message); }
    const res = { at: new Date().toISOString(), sent: r.sent, logs, tail, export: ex, left: store.outCount() };
    if (r.sent.length || ex.length) store.kvPut('flush:last', JSON.stringify(res));
    return res;
  }
  // a phone call in write mode: the sheets this save may write read again first (others may have typed rows there)
  async function preSync(action) {
    const srcs = PRE_SYNC[action]; if (!srcs) return [];
    try { const r = await tailSync(srcs, 300); drainChanged(); return r; } catch (e) { return ['presync ' + e.message]; }
  }
  function setMode(m) {
    if (m !== 'write' && m !== 'read') throw new Error('mode: write | read');
    // at the switch the app spreadsheet has exactly the rows of this copy: remember how many (rows past the end get emptied)
    if (m === 'write' && !isWrite()) APP_EXPORT.forEach((n) => { const x = store.meta('APP', n); if (x) store.kvPut('exportn:' + n, String(x.nrows || 0)); });
    store.kvPut('cfg:mode', m); dropRuntime();
    return { ok: true, mode: m };
  }

  function status() {
    const sheets = store.all('SELECT ss, name, nrows, max_rows, max_cols, at FROM sheets ORDER BY ss, ord');
    const ids = sourceIds(), keyOf = {}; Object.keys(ids).forEach((k) => { keyOf[ids[k]] = k; });
    return {
      app: appId() ? 'set' : 'not set',
      sheets: sheets.map((s) => ({ src: s.ss === 'APP' ? 'APP' : (keyOf[s.ss] || '?'), sheet: s.name, rows: s.nrows, maxRows: s.max_rows, at: s.at ? new Date(s.at).toISOString() : '' })),
      sheetAttErr: store.kvGet('c:sheet_att_err') || '',
      importLast: JSON.parse(store.kvGet('import:last') || 'null'),   // the timed MASTER DATA import (app-do.js)   // gas sheetAttAgg_: a main attendance sheet that could not be read
      outbox: store.outCount(),
      lastSync: JSON.parse(store.kvGet('sync:last') || 'null'),
      afterSave: JSON.parse(store.kvGet('sync:aftersave') || 'null'),
      autoSync: store.kvGet('cfg:autosync') || 'off',
      mode: store.kvGet('cfg:mode') || 'read',
      lastFlush: JSON.parse(store.kvGet('flush:last') || 'null'),
      exportWaiting: APP_EXPORT.filter((n) => store.kvGet('export:' + n) !== null),
      memMB: rt ? Math.round(rt.memBytes() / 1048576) : 0,
    };
  }

  // shadow check: the same m.all the phone got from Apps Script, worked out here from the copy, compared field by field.
  // Fields that differ by nature (time of the reply, cache flags) are left out. The result is kept for /admin/shadow.
  const SKIP = { at: 1, cached: 1, ms: 1 };
  function diff(a, b, path, out) {
    if (out.length >= 40) return;
    if (a === b) return;
    if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9) return;
    if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
      if (Array.isArray(a)) {
        if (a.length !== b.length) out.push(path + ' length ' + a.length + ' vs ' + b.length);
        for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], path + '[' + i + ']', out);
      } else {
        const ks = new Set(Object.keys(a).concat(Object.keys(b)));
        for (const k of ks) { if (SKIP[k]) continue; if (!(k in a) || !(k in b)) { out.push(path + '.' + k + (k in a ? ' only in Apps Script' : ' only here')); continue; } diff(a[k], b[k], path + '.' + k, out); }
      }
      return;
    }
    out.push(path + ': ' + JSON.stringify(a).slice(0, 80) + ' vs ' + JSON.stringify(b).slice(0, 80));
  }
  function shadow(body, reply) {
    const t = Date.now();
    let mine, theirs, out = [];
    try { theirs = JSON.parse(reply); } catch (e) { return { skipped: 'reply not JSON' }; }
    try { mine = JSON.parse(runtime().handle(body)); } catch (e) { out.push('ERROR ' + String(e && e.stack || e).slice(0, 300)); }
    if (mine) diff(theirs, mine, '', out);
    const ms = Date.now() - t, req = (() => { try { const b = JSON.parse(body); return { action: b.action, date: b.date, factory: b.factory }; } catch (e) { return {}; } })();
    const c = JSON.parse(store.kvGet('shadow:count') || '{"same":0,"diff":0}');
    c[out.length ? 'diff' : 'same']++;
    store.kvPut('shadow:count', JSON.stringify(c));
    const rec = { at: new Date().toISOString(), req, ms, diffs: out };
    store.kvPut('shadow:last', JSON.stringify(rec));
    if (out.length) store.kvPut('shadow:lastdiff', JSON.stringify(rec));
    return rec;
  }
  // m.all for one user from the copy (admin check: errors, time, memory) — only sizes are returned, no data
  function tryAll(userId, factory, date) {
    const t = Date.now(), r = runtime();
    const users = r.GAS.get('usersRows_')();
    const user = users.filter((u) => (userId ? String(u.user_id) === userId : String(u.role) === 'Admin'))[0];
    if (!user) return { ok: false, error: 'no such user' };
    const res = r.run('mAllBuild_', factory, date || r.GAS.get('todayStr_')(), user);
    const part = (x) => (x ? (x.ok === false ? 'ERROR ' + x.message : JSON.stringify(x).length + ' bytes') : 'none');
    return { ms: Date.now() - t, memMB: Math.round(r.memBytes() / 1048576), att: part(res.att), out: part(res.out), pms: part(res.pms), rev: part(res.rev),
             loaded: r.GG.loadedSheets().map((s) => s.ss.id.slice(0, 6) + '/' + s.name) };
  }
  // every active user's m.all: Apps Script (with a token made here — same TOKEN_SECRET) against this copy, field by field.
  // The copy is refreshed from Google first. Only the differences are returned (no data).
  async function compareAll(date, build) {
    await refreshAll();
    const r = runtime(), G = r.GAS, out = [];
    const users = G.get('usersRows_')().filter((u) => G.get('isTrue_')(u.active));
    const day = date || G.get('todayStr_')();
    for (const u of users) {
      const facs = String(u.factory || '') ? [String(u.factory)] : ['666', '117'];
      for (const f of facs) {
        const body = JSON.stringify({ action: 'm.all', token: G.get('makeToken_')(String(u.user_id)), date: day, factory: f, lang: 'en', b: build || '' });
        let theirs = null, err = '';
        try { const res = await fetchFn(env.APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow' }); theirs = JSON.parse(await res.text()); } catch (e) { err = 'Apps Script: ' + String(e.message || e).slice(0, 120); }
        const d = [];
        if (theirs) { let mine = null; try { mine = JSON.parse(r.handle(body)); } catch (e) { d.push('ERROR here ' + String(e && e.stack || e).slice(0, 300)); } if (mine) diff(theirs, mine, '', d); }
        out.push({ user: u.user_id, role: u.role, factory: f, same: !err && !d.length, error: err, diffs: d.slice(0, 25) });
      }
    }
    store.kvPut('compare:last', JSON.stringify({ at: new Date().toISOString(), day, out }));
    return { day, same: out.filter((x) => x.same).length, total: out.length, out };
  }
  function shadowReport() {
    return { count: JSON.parse(store.kvGet('shadow:count') || 'null'), last: JSON.parse(store.kvGet('shadow:last') || 'null'), lastDiff: JSON.parse(store.kvGet('shadow:lastdiff') || 'null') };
  }
  // a script property the gas code keeps (e.g. TOKEN_SECRET, so the phones' logins stay valid here)
  function setProp(name, value) {
    if (!/^[A-Z_]{3,40}$/.test(String(name)) || !value) throw new Error('Bad property');
    store.kvPut('prop:' + name, String(value)); dropRuntime();
    return { ok: true };
  }

  function setApp(id) { if (!/^[A-Za-z0-9_-]{20,}$/.test(String(id))) throw new Error('Bad spreadsheet id'); store.kvPut('cfg:app_sheet_id', id); return { ok: true }; }

  return { store, runtime, dropRuntime, drainChanged, isWrite, setMode, tailSync, exportApp, flushAll, preSync, pendingKeys, check, copy, refreshAll, refreshAfterSave, status, setApp, setProp, shadow, shadowReport, tryAll, compareAll, sheetsApi };
}
