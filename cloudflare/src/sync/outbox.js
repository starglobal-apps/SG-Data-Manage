// outbox.js — sends the changes the app made to the main Google Sheets (karigar att, OT att, 117, Data, endline ...),
// in the order they were made. Other people type in the same sheets at the same time, so every change is checked first:
//   - rows written into empty space (a new attendance / output row): the space is read again; if someone filled it in
//     the meantime, the rows go to the next empty rows below instead (never over somebody's row)
//   - rows deleted / changed: the rows are read again and must still be the ones the app saw; if they moved (someone
//     added or removed rows above), they are found nearby and changed there; if they are gone, nothing is deleted
// A change that fails (Google busy / quota) is tried again later; changes after it in the same sheet wait for it.
// Op shapes (from gas/google.js): values {row, col, values, old, input} · deleteRows {start, end, old} ·
// appendRows {length} · append {range, values, input} — each with ssId + sheet.
import { a1 } from '../google/sheets-api.js';

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const blank = (v) => v === '' || v === null || v === undefined || (typeof v === 'string' && !v.trim());
// a cell as a date (y-m-d) in every way it may be written / shown: '8-Dec-2026', '08/12/2026' (d/m or m/d), '2026-12-08'
function dateKeys(v) {
  const s = String(v).trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return [+m[1] + '-' + +m[2] + '-' + +m[3]];
  if ((m = s.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ,]+(\d{2,4})/))) return [(+m[3] < 100 ? 2000 + +m[3] : +m[3]) + '-' + MON[m[2].toLowerCase()] + '-' + +m[1]];
  if ((m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/))) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return [y + '-' + +m[2] + '-' + +m[1], y + '-' + +m[1] + '-' + +m[2]]; }
  return null;
}
export function cellEq(a, b) {
  if (blank(a) && blank(b)) return true;
  if (blank(a) || blank(b)) return false;
  const x = String(a).trim(), y = String(b).trim();
  if (x === y || x.toLowerCase() === y.toLowerCase()) return true;
  const nx = Number(x.replace(/,/g, '')), ny = Number(y.replace(/,/g, ''));
  if (x !== '' && y !== '' && !isNaN(nx) && !isNaN(ny)) return Math.abs(nx - ny) < 1e-9;
  const dx = dateKeys(x), dy = dateKeys(y);
  return !!(dx && dy && dx.some((k) => dy.indexOf(k) >= 0));
}
export function rowEq(a, b, w) {
  for (let j = 0; j < w; j++) if (!cellEq((a || [])[j], (b || [])[j])) return false;
  return true;
}
const width = (rows) => rows.reduce((m, r) => Math.max(m, (r || []).length), 0);
const allBlank = (rows) => rows.every((r) => !r || r.every(blank));

export function createOutbox({ store, api, log }) {
  const say = log || (() => {});
  const sheetIds = {};
  async function sheetIdOf(id, sheet) {
    const k = id + '|' + sheet;
    if (sheetIds[k] === undefined) {
      const m = await api.meta(id), t = sheet.trim().toLowerCase();
      m.sheets.forEach((s) => { sheetIds[id + '|' + s.title] = s.sheetId; sheetIds[id + '|' + s.title.trim().toLowerCase()] = s.sheetId; });
      if (sheetIds[k] === undefined) sheetIds[k] = sheetIds[id + '|' + t];
      if (sheetIds[k] === undefined) throw new Error('Sheet not found: ' + sheet);
    }
    return sheetIds[k];
  }
  const read = (id, sheet, r1, c1, r2, c2) => api.get(id, a1(sheet, r1, c1, r2, c2), { render: 'UNFORMATTED_VALUE', dates: 'FORMATTED_STRING' });
  // the sheet has fewer rows than the write needs (rows moved below somebody's rows, past the end): add rows first
  // (19 Dec 2026: 'OT att' rows 18335.. exceeded the grid and every OT save after it waited)
  async function ensureRows(id, sheet, lastRow) {
    const m = await api.meta(id), t = sheet.trim().toLowerCase(), s = m.sheets.find((x) => x.title === sheet) || m.sheets.find((x) => x.title.trim().toLowerCase() === t);
    if (!s || !s.rows || s.rows >= lastRow) return;
    await api.batchUpdate(id, [{ appendDimension: { sheetId: s.sheetId, dimension: 'ROWS', length: lastRow - s.rows + 50 } }]);
    say('rows added to ' + sheet + ': ' + (lastRow - s.rows + 50));
  }

  // rows written where the app saw empty rows (new rows), or rows changed in place (checked by the whole rows)
  async function doValues(op) {
    const n = op.values.length, w = Math.max(width(op.values), width(op.old || []), 1), old = op.old || [];
    let at = op.row;
    if (allBlank(old)) {
      const cur = await read(op.ssId, op.sheet, op.row, op.col, op.row + n - 1, op.col + w - 1);
      if (!allBlank(cur)) {
        // someone wrote there meanwhile: the first n empty rows (in these columns) below
        const below = await read(op.ssId, op.sheet, op.row, op.col, '', op.col + w - 1);
        let k = 0, run = 0;
        for (; k < below.length + n; k++) { if (!below[k] || below[k].every(blank)) { run++; if (run === n) break; } else run = 0; }
        at = op.row + k - n + 1;
        say('moved ' + op.sheet + ' rows ' + op.row + ' -> ' + at);
      }
    } else {
      // the whole rows as the app saw them, where they were, else nearest within 300 rows (rows added / removed above)
      const full = op.full && op.full.length ? op.full : old, fc = op.full && op.full.length ? 1 : op.col, fw = Math.max(1, width(full));
      const from = Math.max(1, op.row - 300), win = await read(op.ssId, op.sheet, from, fc, op.row + 300 + n, fc + fw - 1);
      const fits = (s) => s >= from && full.every((r, j) => rowEq(win[s - from + j], r, fw));
      let found = -1;
      for (let d = 0; d <= 300 && found < 0; d++) { if (fits(op.row - d)) found = op.row - d; else if (d && fits(op.row + d)) found = op.row + d; }
      if (found < 0) return { state: 'conflict', note: 'rows changed in the sheet before the change was sent' };
      at = found;
      if (at !== op.row) say('found ' + op.sheet + ' rows ' + op.row + ' at ' + at);
    }
    if (at !== op.row) await ensureRows(op.ssId, op.sheet, at + n - 1);
    const vals = op.values.map((r) => { const o = []; for (let j = 0; j < w; j++) o.push(r[j] === undefined ? null : r[j]); return o; });
    try { await api.update(op.ssId, a1(op.sheet, at, op.col, at + n - 1, op.col + w - 1), vals, op.input || 'RAW'); }
    catch (e) {
      if (!/exceeds grid limits/i.test(String((e && e.message) || e))) throw e;
      await ensureRows(op.ssId, op.sheet, at + n - 1);
      await api.update(op.ssId, a1(op.sheet, at, op.col, at + n - 1, op.col + w - 1), vals, op.input || 'RAW');
    }
    return { state: 'done', note: at !== op.row ? 'row ' + op.row + ' -> ' + at : '' };
  }

  // several row deletes of one sheet (one save) in one go
  async function doDeletes(ops) {
    const id = ops[0].ssId, sheet = ops[0].sheet, sid = await sheetIdOf(id, sheet);
    const w = Math.max(1, ...ops.map((o) => width(o.old || [])));
    const lo = Math.min(...ops.map((o) => o.start)), hi = Math.max(...ops.map((o) => o.end));
    const from = Math.max(0, lo - 300), win = await read(id, sheet, from + 1, 1, hi + 300, w);
    // each op's rows: where they were (index in the sheet, 0-based), else the nearest place they are now
    const taken = {}, targets = [];
    for (const op of ops) {
      const n = op.end - op.start, old = op.old || [];
      const fits = (s) => s >= 0 && !taken[s] && old.every((r, j) => rowEq(win[s - from + j], r, w));
      let at = fits(op.start) ? op.start : -1;
      for (let d = 1; at < 0 && d <= 300; d++) { if (fits(op.start - d)) at = op.start - d; else if (fits(op.start + d)) at = op.start + d; }
      if (at < 0) { targets.push({ op, at: -1 }); continue; }
      for (let j = 0; j < n; j++) taken[at + j] = 1;
      targets.push({ op, at, n });
    }
    const del = targets.filter((t) => t.at >= 0).sort((a, b) => b.at - a.at);
    if (del.length) await api.batchUpdate(id, del.map((t) => ({ deleteDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: t.at, endIndex: t.at + t.n } } })));
    return targets.map((t) => (t.at < 0 ? { state: 'skipped', note: 'rows not in the sheet any more' } : { state: 'done', note: t.at !== t.op.start ? 'row ' + (t.op.start + 1) + ' -> ' + (t.at + 1) : '' }));
  }

  async function doOne(op) {
    if (op.kind === 'values') return doValues(op);
    if (op.kind === 'appendRows') { await api.batchUpdate(op.ssId, [{ appendDimension: { sheetId: await sheetIdOf(op.ssId, op.sheet), dimension: 'ROWS', length: op.length } }]); return { state: 'done' }; }
    if (op.kind === 'append') { await api.append(op.ssId, op.range, op.values, op.input || 'RAW'); return { state: 'done' }; }
    return { state: 'skipped', note: 'unknown change ' + op.kind };
  }

  // sends what is waiting (oldest first); returns what happened. A sheet whose change failed waits (order matters).
  // Up to `limit` sends, looked for in a wide window: the changes of a sheet that waits never hold back the other
  // sheets (19 Dec 2026: 76 waiting OT att changes filled the first 40 and karigar att saves were not sent)
  async function flush(limit) {
    const max = limit || 40, list = store.outNext(Math.max(400, max * 10)), blocked = {}, out = [], touched = {};
    let sends = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i], op = it.op, key = op.ssId + '|' + op.sheet;
      if (blocked[key]) continue;
      if (it.wait) { blocked[key] = 1; continue; }   // failed less than a minute ago: this sheet waits (Google quota, order)
      if (sends >= max) break;
      sends++;
      let group = [it];
      if (op.kind === 'deleteRows') { while (i + 1 < list.length && list[i + 1].op.kind === 'deleteRows' && list[i + 1].op.ssId === op.ssId && list[i + 1].op.sheet === op.sheet) group.push(list[++i]); }
      try {
        const res = op.kind === 'deleteRows' ? await doDeletes(group.map((g) => g.op)) : [await doOne(op)];
        group.forEach((g, k) => {
          const r = res[k];
          store.outMark(g.id, r.state, r.note || null);
          out.push({ id: g.id, sheet: op.sheet, kind: g.op.kind, state: r.state, note: r.note || '' });
          if (r.state === 'conflict') blocked[key] = 1;
        });
        touched[key] = { ssId: op.ssId, sheet: op.sheet };
      } catch (e) {
        const msg = String((e && e.message) || e);
        // never given up on (a save must reach the sheet): retried on every send and every 5 min until it goes
        group.forEach((g) => store.outMark(g.id, 'retry', msg));
        out.push({ id: it.id, sheet: op.sheet, kind: op.kind, state: 'retry', note: msg.slice(0, 160) });
        blocked[key] = 1;
      }
    }
    return { sent: out, touched: Object.values(touched) };
  }

  return { flush };
}
