// do-core.js — what the Durable Object (app-do.js) does, without Cloudflare-only imports (node tests use it as is).
//   runtime()            the gas code on the store (gas/runtime.js), made once per Durable Object life
//   check()              which source spreadsheets the service account can open (sharing done right?)
//   copy(src)            first full copy of a spreadsheet's sheets from Google into the store
//   status()             what is in the store: sheets, rows, outbox
import { createRuntime } from './gas/runtime.js';
import { createStore } from './gas/store.js';
import { createSheetsApi, colLetter } from './google/sheets-api.js';

// sheets of each source spreadsheet the gas code reads (gas/Import.js IMPORT_JOBS, CFG.FINAL_TARGETS, Target.js, Defects.js)
export const SOURCE_SHEETS = {
  ATT: [' karigar att_666', 'OT att', '117', 'Data'],
  STITCH117: ['FAC117-Stitching Output'],
  PACKING: ['Finishing_Res'],
  ENDLINE: ['Quality Endline data', 'Defect validation'],
  LOADING: ['loading_chalaan', 'Unloading_chalaan'],
  ALLORDER: ['All Orders'],
  PLAN: ['Making Plan Response for Production'],
  CUTTING: ['cutting data_R'],
  COST: ['Making Bulletin Data'],
};
// the gas code reads the bulletin with dates as serial numbers (Target.js); everything else with dates as text
const DATES_AS = { COST: 'SERIAL_NUMBER' };
// app spreadsheet sheets the app uses (APP SUMMARY is worked out by overrides.js summaryAgg_, not copied)
export const APP_SHEETS = ['USERS', 'SETTINGS', 'ATTENDANCE', 'OUTPUT', 'MASTER DATA'];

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

  function runtime() {
    if (!rt) {
      rt = createRuntime({ sql, txn, sourceIds: sourceIds(), appId: 'APP' });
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
  async function copy(src) {
    const g = sheetsApi(), isApp = src === 'APP', id = isApp ? appId() : sourceIds()[src];
    if (!id) throw new Error('No spreadsheet id for ' + src);
    const want = isApp ? APP_SHEETS : SOURCE_SHEETS[src];
    if (!want) throw new Error('Unknown source ' + src);
    const m = await g.meta(id), done = [];
    let anyChange = false;
    for (const name of want) {
      const sp = findSheet(m.sheets, name);
      if (!sp) { done.push({ sheet: name, error: 'not in the spreadsheet' }); continue; }
      const range = "'" + sp.title.replace(/'/g, "''") + "'!A1:" + colLetter(Math.max(1, sp.cols));   // stored under the name the code uses
      let rows;
      if (isApp && name !== 'MASTER DATA') {
        // date cells as Dates (what SpreadsheetApp gives the code): serial number + a date-looking display text
        const [raw, shown] = await g.batchGet(id, [range], { render: 'UNFORMATTED_VALUE', dates: 'SERIAL_NUMBER' }).then(async (a) => [a[0], (await g.batchGet(id, [range], { render: 'FORMATTED_VALUE' }))[0]]);
        rows = raw.map((r, i) => r.map((v, j) => (typeof v === 'number' && shown[i] && typeof shown[i][j] === 'string' && looksDate(shown[i][j].trim()) ? serialToDate(v) : v)));
      } else {
        rows = await g.get(id, range, { render: 'UNFORMATTED_VALUE', dates: isApp ? 'FORMATTED_STRING' : (DATES_AS[src] || 'FORMATTED_STRING') });
      }
      const sid = isApp ? 'APP' : id;
      let changed = 0;
      txn(() => { changed = store.replaceRows(sid, name, rows, { maxRows: sp.rows, maxCols: sp.cols, sid: sp.sheetId, ord: sp.index }); });
      if (changed) anyChange = true;
      done.push({ sheet: name, rows: rows.length, cols: sp.cols, changed });
      rows = null;
    }
    if (isApp && m.locale) store.kvPut('cfg:app_locale', m.locale);   // DATEVALUE of the APP SUMMARY formulas follows it
    if (anyChange) dropRuntime();   // the next call reads the new copy (and builds its caches again)
    store.kvPut('copy:' + src, JSON.stringify({ at: Date.now(), sheets: done }));
    return { src, title: m.title, sheets: done, changed: anyChange };
  }

  // every source + the app sheets again (only changed parts are written); one source failing does not stop the others
  async function refreshAll() {
    const t = Date.now(), out = [];
    for (const k of Object.keys(SOURCE_SHEETS).concat(appId() ? ['APP'] : [])) {
      if (!sourceIds()[k] && k !== 'APP') continue;
      try { const r = await copy(k); out.push(k + (r.changed ? ' changed' : '')); } catch (e) { out.push(k + ' ERROR ' + String(e.message || e).slice(0, 120)); }
    }
    const res = { at: new Date().toISOString(), ms: Date.now() - t, done: out };
    store.kvPut('sync:last', JSON.stringify(res));
    return res;
  }

  function status() {
    const sheets = store.all('SELECT ss, name, nrows, max_rows, max_cols, at FROM sheets ORDER BY ss, ord');
    const ids = sourceIds(), keyOf = {}; Object.keys(ids).forEach((k) => { keyOf[ids[k]] = k; });
    return {
      app: appId() ? 'set' : 'not set',
      sheets: sheets.map((s) => ({ src: s.ss === 'APP' ? 'APP' : (keyOf[s.ss] || '?'), sheet: s.name, rows: s.nrows, at: s.at ? new Date(s.at).toISOString() : '' })),
      outbox: store.outCount(),
      lastSync: JSON.parse(store.kvGet('sync:last') || 'null'),
      autoSync: store.kvGet('cfg:autosync') || 'off',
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

  return { store, runtime, dropRuntime, check, copy, refreshAll, status, setApp, setProp, shadow, shadowReport, tryAll, compareAll, sheetsApi };
}
