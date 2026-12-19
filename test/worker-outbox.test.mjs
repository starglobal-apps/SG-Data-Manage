// The outbox (cloudflare/src/sync/outbox.js) when people type in the main sheets at the same time, and the write mode
// of the Durable Object (save here -> main sheets + app spreadsheet). Run: node test/worker-outbox.test.mjs  ('0 FAIL')
import { DatabaseSync } from 'node:sqlite';
import { createGoogle } from '../cloudflare/src/gas/google.js';
import { createOutbox, cellEq } from '../cloudflare/src/sync/outbox.js';
import { createStore, nodeSql } from '../cloudflare/src/gas/store.js';

const RESULTS = [];
const check = (name, ok, info) => RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (!ok && info !== undefined ? ' -> ' + JSON.stringify(info).slice(0, 500) : ''));

// "Google": a fake workbook behind an async API like sheets-api.js; busy = how many next calls fail with 429
function fakeGoogle(sheets) {
  const G = createGoogle({ tz: 'Asia/Kolkata' }), V = G.services.Sheets.Spreadsheets, calls = { n: 0, busy: 0 };
  Object.keys(sheets).forEach((n) => { const sh = G.ssById('S').insertSheet(n); sh.maxRows = 1000; sh.maxCols = 30; sh.data = sheets[n].map((r) => r.slice()); });
  const busy = () => { calls.n++; if (calls.busy > 0) { calls.busy--; throw new Error('Google Sheets 429: quota'); } };
  const api = {
    meta: async (id) => { busy(); return { sheets: V.get(id).sheets.map((s) => ({ title: s.properties.title, sheetId: s.properties.sheetId, rows: s.properties.gridProperties.rowCount, cols: s.properties.gridProperties.columnCount })) }; },
    get: async (id, range) => { busy(); return V.Values.get(id, range, {}).values; },
    update: async (id, range, values) => { busy(); return V.Values.update({ values }, id, range, {}); },
    append: async (id, range, values) => { busy(); return V.Values.append({ values }, id, range, {}); },
    batchUpdate: async (id, requests) => { busy(); return V.batchUpdate({ requests }, id); },
  };
  return { G, api, calls, rows: (n) => G.ssById('S').getSheetByName(n).rows.map((r) => (r || []).map((v) => (v === undefined || v === null ? '' : v))).map((r) => { let i = r.length; while (i && r[i - 1] === '') i--; return r.slice(0, i); }).filter((r, i, a) => r.length || a.slice(i).some((x) => x.length)) };
}
function memStore(ops) {
  const list = ops.map((op, i) => ({ id: i + 1, tries: 0, op })), marks = {};
  return { marks, outNext: () => list.filter((x) => !marks[x.id] || marks[x.id] === 'retry'), outMark: (id, st, note) => { marks[id] = st; const x = list.find((y) => y.id === id); x.tries++; x.note = note; } };
}
const H = ['', '', 'Date', 'location', 'department', 'designation', 'hours', 'count'];
const row = (d, dept, role, n) => ['', '', d, 'FAC666', dept, role, 8, n];

// 1. new rows (written where the app saw empty rows): someone typed a row there meanwhile -> the next empty rows
{
  const F = fakeGoogle({ att: [H, row('8-Dec-2026', 'L1', 'Operator', 10), row('8-Dec-2026', 'HR', 'Helper', 2)] });   // HR's row 3 is new
  const st = memStore([{ kind: 'values', ssId: 'S', sheet: 'att', row: 3, col: 3, values: [['8-Dec-2026', 'FAC666', 'L2', 'Operator', 8, 20], ['8-Dec-2026', 'FAC666', 'L2', 'Helper', 8, 4]], old: [[], []] }]);
  const r = await createOutbox({ store: st, api: F.api }).flush();
  const got = F.rows('att');
  check('new rows: someone filled the empty space meanwhile -> written below, their row kept', got.length === 5 && got[2][4] === 'HR' && got[3][4] === 'L2' && got[4][5] === 'Helper' && r.sent[0].state === 'done' && /3 -> 4/.test(r.sent[0].note), [got, r.sent]);
}
// 2. deleting a line's rows after a row was added above -> the right rows found and deleted
{
  const F = fakeGoogle({ att: [H, row('8-Dec-2026', 'NEW', 'X', 1), row('7-Dec-2026', 'L1', 'Operator', 9), row('8-Dec-2026', 'L1', 'Operator', 10), row('8-Dec-2026', 'L1', 'Helper', 3), row('8-Dec-2026', 'L2', 'Operator', 5)] });
  // the app saw L1 8-Dec at rows 3-4 (0-based 2, 3); deletes are sent highest first, as gas does
  const st = memStore([
    { kind: 'deleteRows', ssId: 'S', sheet: 'att', start: 3, end: 4, old: [row('8-Dec-2026', 'L1', 'Helper', 3)] },
    { kind: 'deleteRows', ssId: 'S', sheet: 'att', start: 2, end: 3, old: [row('8-Dec-2026', 'L1', 'Operator', 10)] }]);
  const r = await createOutbox({ store: st, api: F.api }).flush();
  const got = F.rows('att');
  check('delete after a row was added above: the line\'s own rows deleted, nobody else\'s', got.length === 4 && got.map((x) => x[4] + x[2]).join() === 'department' + 'Date,NEW8-Dec-2026,L17-Dec-2026,L28-Dec-2026' && r.sent.every((x) => x.state === 'done'), [got, r.sent]);
}
// 3. rows already gone -> nothing deleted
{
  const F = fakeGoogle({ att: [H, row('8-Dec-2026', 'L2', 'Operator', 5)] });
  const st = memStore([{ kind: 'deleteRows', ssId: 'S', sheet: 'att', start: 1, end: 2, old: [row('8-Dec-2026', 'L1', 'Operator', 10)] }]);
  const r = await createOutbox({ store: st, api: F.api }).flush();
  check('rows already gone: nothing deleted (skipped)', F.rows('att').length === 2 && r.sent[0].state === 'skipped', r.sent);
}
// 4. a cell changed in a row that moved down (rows added above) -> found by the whole row
{
  const F = fakeGoogle({ data: [['Date', 'Line', 'SRN', 'Output'], ['x', 'A', 'S1', 1], ['8-Dec-2026', 'L1', 'SRN0620A', 100], ['8-Dec-2026', 'L1', 'SRN0621A', 100]] });
  const st = memStore([{ kind: 'values', ssId: 'S', sheet: 'data', row: 2, col: 4, values: [[150]], old: [[100]], full: [['8-Dec-2026', 'L1', 'SRN0620A', 100]] }]);
  const r = await createOutbox({ store: st, api: F.api }).flush();
  const got = F.rows('data');
  check('change in a moved row: the right row (whole row matched), not the one with the same old value', got[2][3] === 150 && got[3][3] === 100 && r.sent[0].state === 'done', [got, r.sent]);
}
// 5. the row was changed by someone else -> not overwritten (conflict, the admin sees it)
{
  const F = fakeGoogle({ data: [['Date', 'Line', 'SRN', 'Output'], ['8-Dec-2026', 'L1', 'SRN0620A', 120]] });
  const st = memStore([{ kind: 'values', ssId: 'S', sheet: 'data', row: 2, col: 4, values: [[150]], old: [[100]], full: [['8-Dec-2026', 'L1', 'SRN0620A', 100]] }]);
  const r = await createOutbox({ store: st, api: F.api }).flush();
  check('row changed by someone else: left as it is (conflict)', F.rows('data')[1][3] === 120 && r.sent[0].state === 'conflict', r.sent);
}
// 6. Google busy: that sheet waits (order kept), another sheet goes on; next time it is sent
{
  const F = fakeGoogle({ a: [H], b: [H] });
  const st = memStore([
    { kind: 'values', ssId: 'S', sheet: 'a', row: 2, col: 3, values: [['8-Dec-2026']], old: [[]] },
    { kind: 'values', ssId: 'S', sheet: 'a', row: 3, col: 3, values: [['9-Dec-2026']], old: [[]] },
    { kind: 'values', ssId: 'S', sheet: 'b', row: 2, col: 3, values: [['8-Dec-2026']], old: [[]] }]);
  F.calls.busy = 1;
  const ob = createOutbox({ store: st, api: F.api });
  const r1 = await ob.flush();
  check('Google busy: that sheet waits (its next change not sent before it), the other sheet is sent', st.marks[1] === 'retry' && !st.marks[2] && st.marks[3] === 'done', [st.marks, r1.sent]);
  const r2 = await ob.flush();
  check('next send: the waiting changes go in order', F.rows('a').map((x) => x[2]).join() === 'Date,8-Dec-2026,9-Dec-2026' && st.marks[1] === 'done' && st.marks[2] === 'done', [F.rows('a'), st.marks]);
}
// 7. cells compared the way Google may show them
check('cell compare: 8-Dec-2026 = 08/12/2026 = 2026-12-08, "10" = 10, case', cellEq('8-Dec-2026', '08/12/2026') && cellEq('2026-12-08', '8-Dec-2026') && cellEq('10', 10) && cellEq('Operator', 'operator') && !cellEq('L1', 'L2') && !cellEq('', 'x'));

// 9. rows moved below somebody's rows past the end of the sheet: rows are added first (19 Dec 2026: OT att was stuck)
{
  const F = fakeGoogle({ att: [H, row('8-Dec-2026', 'L1', 'Operator', 10), row('8-Dec-2026', 'HR', 'Helper', 2)] });
  F.G.ssById('S').getSheetByName('att').maxRows = 4;
  const st = memStore([{ kind: 'values', ssId: 'S', sheet: 'att', row: 3, col: 3, values: [['8-Dec-2026', 'FAC666', 'L2', 'Operator', 8, 20], ['8-Dec-2026', 'FAC666', 'L2', 'Helper', 8, 4]], old: [[], []] }]);
  const logs = [], r = await createOutbox({ store: st, api: F.api, log: (m) => logs.push(m) }).flush();
  const got = F.rows('att');
  check('moved past the end of the sheet: rows added, written below the HR row', r.sent[0].state === 'done' && got.length === 5 && got[2][4] === 'HR' && got[3][4] === 'L2' && got[4][5] === 'Helper' && F.G.ssById('S').getSheetByName('att').maxRows >= 5 && logs.some((m) => /rows added/.test(m)), [r, got, logs]);
}
// 8. a sheet that waits (its first change keeps failing) never holds back the changes of another sheet
{
  const F = fakeGoogle({ att: [H], ot: [H] });
  const ops = [];
  for (let k = 0; k < 45; k++) ops.push({ kind: 'values', ssId: 'S', sheet: 'nosuch', row: 2 + k, col: 3, values: [['x']], old: [[]] });
  ops.push({ kind: 'values', ssId: 'S', sheet: 'att', row: 2, col: 3, values: [['8-Dec-2026', 'FAC666', 'L9', 'Operator', 8, 5]], old: [[]] });
  const list = ops.map((op, i) => ({ id: i + 1, tries: 0, op })), marks = {};
  const st = { outNext: (lim) => list.filter((x) => !marks[x.id] || marks[x.id] === 'retry').slice(0, lim), outMark: (id, s) => { marks[id] = s; } };
  const r = await createOutbox({ store: st, api: F.api }).flush(40);
  check('a sheet stuck on its first change: the other sheet\'s change behind 45 of them is still sent', marks[46] === 'done' && F.rows('att')[1][4] === 'L9' && marks[1] === 'retry' && !marks[2], [marks[46], marks[1], marks[2], r.sent.length]);
}

console.log(RESULTS.join('\n'));
console.log('\n' + RESULTS.filter((r) => r.startsWith('FAIL')).length + ' FAIL / ' + RESULTS.length);
