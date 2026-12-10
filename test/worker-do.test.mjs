// Tests of the Durable Object core (cloudflare/src/do-core.js) against a fake Google Sheets REST API.
// Run from the repo root: node test/worker-do.test.mjs   (expects '0 FAIL')
import { DatabaseSync } from 'node:sqlite';
import { createCore, serialToDate, SOURCE_SHEETS } from '../cloudflare/src/do-core.js';
import { nodeSql } from '../cloudflare/src/gas/store.js';
import worker from '../cloudflare/src/index.js';
import { AppDO } from '../cloudflare/src/app-do.js';

const RESULTS = [];
const check = (name, ok, info) => RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (!ok && info !== undefined ? ' -> ' + JSON.stringify(info).slice(0, 500) : ''));

// ---------- fake Google: spreadsheets as { id: { title, sheets: { name: rows } } }, cells may be Date ----------
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const toSerial = (d) => (d.getTime() + 5.5 * 3600000) / 86400000 + 25569;
const showDate = (d) => { const x = new Date(d.getTime() + 5.5 * 3600000); return x.getUTCDate() + '-' + MON[x.getUTCMonth()] + '-' + x.getUTCFullYear(); };
const GOOGLE = {};
const ids = {}; Object.keys(SOURCE_SHEETS).forEach((k, i) => { ids[k] = 'src' + i + 'xxxxxxxxxxxxxxxxxxxx'; GOOGLE[ids[k]] = { title: k, sheets: {} }; SOURCE_SHEETS[k].forEach((n) => { GOOGLE[ids[k]].sheets[n] = [['h1', 'h2', 'h3']]; }); });
const APPID = 'appSheetIdxxxxxxxxxxxxxxxxx';
const D1 = new Date('2026-12-08T04:30:00Z');   // 10:00 IST
GOOGLE[APPID] = { title: 'Star Production', sheets: {
  USERS: [['user_id', 'name', 'pin', 'role', 'factory', 'depts', 'active', 'created_at'], ['admin', 'Admin', '1111', 'Admin', '', '', true, D1]],
  SETTINGS: [['type', 'key', 'value', 'factory', 'extra', 'active'], ['DEPT', 'L1', 'L1', '666', 'STITCH', true]],
  ATTENDANCE: [['table'], ['Attendance', 'id1', '2026-12-08', '666', 'L1', 'Final', 'Operator', 8, 20]],
  OUTPUT: [['table']],
  'MASTER DATA': [['FAC666-Final Attendance'], [], ['["08-Dec-2026",666]']],
  'APP SUMMARY': [['x']],
} };
GOOGLE[ids.ATT].sheets[' karigar att_666'] = [['', '', 'Date', 'location'], ['', '', '8-Dec-2026', 'FAC666']];
GOOGLE[ids.COST].sheets['Making Bulletin Data'] = [['ts'], [D1, '2026-12-08', 'SRN0620A']];
const calls = [];
function render(v, q) {
  const vr = q.get('valueRenderOption'), dr = q.get('dateTimeRenderOption');
  if (v instanceof Date) return vr === 'FORMATTED_VALUE' || dr === 'FORMATTED_STRING' ? showDate(v) : toSerial(v);
  return vr === 'FORMATTED_VALUE' ? String(v) : v;
}
async function fakeFetch(url, init) {
  const u = new URL(url); calls.push(u.pathname);
  const ok = (o) => new Response(JSON.stringify(o), { status: 200 });
  if (u.hostname === 'oauth2.googleapis.com') return ok({ access_token: 'tok', expires_in: 3600 });
  const m = u.pathname.match(/^\/v4\/spreadsheets\/([^/:]+)(?::batchUpdate)?(?:\/values(?::batchGet|\/(.+)))?$/);
  const ss = GOOGLE[m[1]]; if (!ss) return new Response(JSON.stringify({ error: { message: 'The caller does not have permission' } }), { status: 403 });
  const get = (range) => { const name = decodeURIComponent(range).match(/^'((?:[^']|'')*)'!/)[1].replace(/''/g, "'"); return (ss.sheets[name] || []).map((r) => r.map((v) => render(v, u.searchParams))); };
  if (u.pathname.endsWith('/values:batchGet')) return ok({ valueRanges: u.searchParams.getAll('ranges').map((r) => ({ values: get(r) })) });
  if (m[2]) return ok({ values: get(m[2]) });
  return ok({ properties: { title: ss.title, locale: 'en_IN', timeZone: 'Asia/Kolkata' }, sheets: Object.keys(ss.sheets).map((n, i) => ({ properties: { title: n, sheetId: 100 + i, index: i, gridProperties: { rowCount: 1000, columnCount: 40 } } })) });
}
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64');
const env = { GOOGLE_SA_KEY: JSON.stringify({ type: 'service_account', client_email: 'robot@x.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\n' + der + '\n-----END PRIVATE KEY-----\n', token_uri: 'https://oauth2.googleapis.com/token' }), SOURCE_IDS: JSON.stringify(ids) };

const sql = nodeSql(DatabaseSync);
const txn = (fn) => { sql.db.exec('BEGIN'); try { fn(); sql.db.exec('COMMIT'); } catch (e) { sql.db.exec('ROLLBACK'); throw e; } };
const core = createCore({ sql, txn, env, fetchImpl: fakeFetch });

// check: every source opens, the app sheet after it is set
core.setApp(APPID);
const ck = await core.check();
check('check: service account email + every source and the app spreadsheet open, no sheet missing', ck.email === 'robot@x.iam.gserviceaccount.com' && ck.sources.length === 10 && ck.sources.every((s) => s.ok && !s.missing.length), ck);
// copy everything
for (const k of Object.keys(SOURCE_SHEETS).concat(['APP'])) await core.copy(k);
const st = core.status();
check('copy: all source sheets + app sheets in the store', st.sheets.length === 14 + 5 && st.sheets.some((s) => s.src === 'ATT' && s.sheet === ' karigar att_666' && s.rows === 2), st);
const rt = core.runtime(), G = rt.GAS;
const users = G.get('readTab_')('USERS');
check('app sheet date cell -> Date -> date only, like SpreadsheetApp (created_at 2026-12-08)', users.length === 1 && users[0].created_at === '2026-12-08' && users[0].pin === '1111', users);
const att = G.get('readTab_')('ATT_DAILY');
check('ATTENDANCE table rows read by the gas code', att.length === 1 && att[0].count === 20 && att[0].dept === 'L1', att);
const kg = rt.GG.services.Sheets.Spreadsheets.Values.get(ids.ATT, "' karigar att_666'!A1:D", { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' }).values;
check('source sheet copy: same columns, same order', JSON.stringify(kg) === JSON.stringify([['', '', 'Date', 'location'], ['', '', '8-Dec-2026', 'FAC666']]), kg);
const bl = rt.GG.services.Sheets.Spreadsheets.Values.get(ids.COST, "'Making Bulletin Data'!A2:C", { valueRenderOption: 'UNFORMATTED_VALUE' }).values;
check('bulletin dates kept as serial numbers (what Target.js reads)', typeof bl[0][0] === 'number' && Math.abs(bl[0][0] - toSerial(D1)) < 1e-6, bl);
check('serialToDate is the inverse of the sheet serial (IST)', serialToDate(toSerial(D1)).getTime() === D1.getTime());
const md = G.get('getSS_')().getSheetByName('MASTER DATA').getRange(3, 1).getValue();
check('MASTER DATA copied as text', md === '["08-Dec-2026",666]', md);
// refresh: nothing changed in Google -> nothing written; one cell changed -> one chunk written, the code sees it
const w0 = sql.db.prepare("SELECT COUNT(*) AS n FROM chunks").get().n;
const r0 = await core.refreshAll();
check('refresh with no change in Google: no sheet reported changed', r0.done.every((x) => !/changed|ERROR/.test(x)), r0);
GOOGLE[ids.ATT].sheets[' karigar att_666'][1][3] = 'FAC117';
const rf1 = await core.refreshAll();
const kg2 = core.runtime().GG.services.Sheets.Spreadsheets.Values.get(ids.ATT, "' karigar att_666'!D2", { valueRenderOption: 'UNFORMATTED_VALUE' }).values;
check('refresh after one cell changed: only ATT changed, the code reads the new value', rf1.done.filter((x) => /changed/.test(x)).join() === 'ATT changed' && kg2[0][0] === 'FAC117' && sql.db.prepare("SELECT COUNT(*) AS n FROM chunks").get().n === w0, [rf1, kg2]);
GOOGLE[ids.ATT].sheets[' karigar att_666'].pop();
await core.refreshAll();
check('refresh after a row was deleted in Google: the copy has one row less', core.status().sheets.find((s) => s.sheet === ' karigar att_666').rows === 1);
// a sheet the robot cannot open
const ids2 = Object.assign({}, ids, { PLAN: 'notSharedxxxxxxxxxxxxxxxxxx' });
const core2 = createCore({ sql: nodeSql(DatabaseSync), txn: (f) => f(), env: Object.assign({}, env, { SOURCE_IDS: JSON.stringify(ids2) }), fetchImpl: fakeFetch });
const ck2 = await core2.check();
check('check: a sheet not shared shows the Google error', ck2.sources.find((s) => s.key === 'PLAN').ok === false && /permission/.test(ck2.sources.find((s) => s.key === 'PLAN').error), ck2);

// ---------- the Durable Object class: a phone call answered from the copy; after a save it waits for the new copy ----------
{
  globalThis.fetch = fakeFetch;
  const state = { storage: { sql, transactionSync: txn, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const dobj = new AppDO(state, env);
  const tok = dobj.core.runtime().GAS.get('makeToken_')('admin');
  const ask = () => dobj.fetch(new Request('https://do/internal/api', { method: 'POST', body: JSON.stringify({ action: 'me', token: tok, lang: 'en' }) })).then((r) => r.json());
  const me = await ask();
  check('DO /internal/api: a phone call (me) answered by the gas code from the copy', me.ok && me.user && me.user.user_id === 'admin', me);
  GOOGLE[APPID].sheets.USERS[1][1] = 'Admin Renamed';   // the save changed USERS in Google
  await dobj.fetch(new Request('https://do/internal/saved', { method: 'POST', body: JSON.stringify({ action: 'users.save', master: false }) }));
  const me2 = await ask();
  check('after /internal/saved the next call waits for the new copy (sees the change)', me2.ok && me2.user && me2.user.name === 'Admin Renamed', me2);
}

// ---------- Worker: /admin/* only with the right key ----------
let doHits = 0;
const fakeEnv = { DB: null, APP: { idFromName: () => 'id', get: () => ({ fetch: async () => { doHits++; return new Response('{"ok":true}'); } }) } };
const r1 = await worker.fetch(new Request('https://w.dev/admin/status?k=wrong'), fakeEnv, { waitUntil() {} });
const r2 = await worker.fetch(new Request('https://w.dev/admin/status'), fakeEnv, { waitUntil() {} });
check('admin routes: wrong / missing key -> 404, the Durable Object is not reached', r1.status === 404 && r2.status === 404 && doHits === 0, [r1.status, r2.status, doHits]);

console.log(RESULTS.join('\n'));
console.log('\n' + RESULTS.filter((r) => r.startsWith('FAIL')).length + ' FAIL / ' + RESULTS.length);
