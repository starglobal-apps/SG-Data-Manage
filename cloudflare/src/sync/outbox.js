// outbox.js — sends the changes the app made to the main Google Sheets (karigar att, OT att, 117, Data, endline ...),
// in the order they were made. Other people type in the same sheets at the same time, and a send can be cut off after
// Google took it, so every change is checked against the sheet as it is NOW (22 Dec 2026, user: no gaps, no doubles):
//   - new rows go right under the last row that has data — in the columns the app writes: a formula's 0 further down is
//     not data (OT att, column J: rows were written 213 rows too low). The same rows already there: not written again.
//   - one line's attendance (line): its new rows are written, then every other row of that line + date (+ OT / Night) is
//     deleted; sent twice, or cut off half way and sent again, it ends in the same rows
//   - cells changed / rows deleted: the row the app saw is looked up (it may have moved; cells somebody filled since, like
//     the HR status, do not matter); gone -> nothing is touched
// A change that fails (Google busy / quota) is tried again later; changes after it in the same sheet wait for it.
// Op shapes (from gas/google.js, runtime.js asOne): values {row, col, values, old, full, input} · deleteRows {start, end,
// old} · line {match {date, dept, night, cDate, cDept, cOt}, col, values, input} · append {range, values, input} ·
// appendRows {length} (not needed any more: rows are added when a write needs them) — each with ssId + sheet.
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
// nothing typed there: blank, or the 0 a formula shows on an empty row
const emptyish = (v) => blank(v) || v === 0 || v === '0';
export const emptyRow = (r) => !r || r.every(emptyish);
const allBlank = (rows) => rows.every((r) => !r || r.every(blank));
// a date cell as the app reads it (gas dateKey_): 22-Dec-2026, 2026-12-22, m/d/y — else d/m/y
export function dayOf(v) {
  const s = String(v === null || v === undefined ? '' : v).trim(), p2 = (n) => ('0' + n).slice(-2); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + p2(m[2]) + '-' + p2(m[3]);
  if ((m = s.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ,]+(\d{2,4})/))) { const k = MON[m[2].toLowerCase()]; return k ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) + '-' + p2(k) + '-' + p2(m[1]) : ''; }
  if ((m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/))) return +m[1] <= 12 ? m[3] + '-' + p2(m[1]) + '-' + p2(m[2]) : m[3] + '-' + p2(m[2]) + '-' + p2(m[1]);
  return '';
}
// the row the app saw, as it is in the sheet now: every cell that had something is the same (cells empty then may be filled)
function sameRow(now, saw, w) {
  let n = 0;
  for (let j = 0; j < w; j++) { const v = (saw || [])[j]; if (blank(v)) continue; if (!cellEq((now || [])[j], v)) return false; n++; }
  return n > 0;
}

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
  // the sheet has fewer rows than the write needs: rows added first (19 Dec 2026: 'OT att' was full, every OT save waited)
  async function ensureRows(id, sheet, lastRow) {
    const m = await api.meta(id), t = sheet.trim().toLowerCase(), s = m.sheets.find((x) => x.title === sheet) || m.sheets.find((x) => x.title.trim().toLowerCase() === t);
    if (!s || !s.rows || s.rows >= lastRow) return;
    await api.batchUpdate(id, [{ appendDimension: { sheetId: s.sheetId, dimension: 'ROWS', length: lastRow - s.rows + 50 } }]);
    say('rows added to ' + sheet + ': ' + (lastRow - s.rows + 50));
  }
  async function put(op, at, values) {
    const w = width(values), end = at + values.length - 1, range = a1(op.sheet, at, op.col, end, op.col + w - 1);
    const vals = values.map((r) => { const o = []; for (let j = 0; j < w; j++) o.push(r[j] === undefined ? null : r[j]); return o; });
    try { await api.update(op.ssId, range, vals, op.input || 'RAW'); }
    catch (e) {
      if (!/exceeds grid limits/i.test(String((e && e.message) || e))) throw e;
      await ensureRows(op.ssId, op.sheet, end);
      await api.update(op.ssId, range, vals, op.input || 'RAW');
    }
  }
  // the columns (1-based) a write really fills; null cells (formula columns) are left alone and do not count
  function writes(op) { const s = new Set(); op.values.forEach((r) => r.forEach((v, j) => { if (v !== null && v !== undefined) s.add(op.col + j); })); return [...s].sort((a, b) => a - b); }
  const rowIs = (now, c1, vals, col, cols) => cols.every((c) => { const v = vals[c - col]; return v === null || v === undefined || cellEq((now || [])[c - c1], v); });

  // rows that did not exist for the app: right under the last data row, once
  async function doNew(op) {
    const n = op.values.length, cols = writes(op); if (!cols.length) return { state: 'done' };
    const c1 = cols[0], c2 = cols[cols.length - 1], hasData = (r) => cols.some((c) => !emptyish((r || [])[c - c1]));
    let from = Math.max(1, op.row - 400), win = await read(op.ssId, op.sheet, from, c1, '', c2);
    let k = win.length - 1; while (k >= 0 && !hasData(win[k])) k--;
    if (k < 0 && from > 1) { from = 1; win = await read(op.ssId, op.sheet, 1, c1, '', c2); k = win.length - 1; while (k >= 0 && !hasData(win[k])) k--; }
    // the very same rows are there: Google took this change before and the answer was lost (or they were typed by hand)
    for (let s = k - n + 1; s >= 0; s--) if (op.values.every((v, i) => rowIs(win[s + i], c1, v, op.col, cols))) return { state: 'done', note: 'already there, row ' + (from + s) };
    const last = k < 0 ? 0 : from + k;
    const at = last < 3 && op.row <= 3 ? Math.max(last + 1, op.row) : last + 1;   // under the header rows of an empty sheet
    if (at !== op.row) say('moved ' + op.sheet + ' rows ' + op.row + ' -> ' + at);
    await put(op, at, op.values);
    return { state: 'done', note: at !== op.row ? 'row ' + op.row + ' -> ' + at : '' };
  }

  async function doValues(op) {
    const n = op.values.length, old = op.old || [], full = op.full && op.full.length ? op.full : old;
    if (full.every(emptyRow)) return allBlank(op.values) ? { state: 'done' } : doNew(op);
    // cells of rows the app saw: where they were, else the nearest place they are now (rows added / removed above)
    const fc = op.full && op.full.length ? 1 : op.col, fw = Math.max(1, width(full)), from = Math.max(1, op.row - 300);
    const win = await read(op.ssId, op.sheet, from, fc, op.row + 300 + n, fc + fw - 1);
    const near = (rows) => { const fits = (s) => s >= from && rows.every((r, j) => emptyRow(r) || sameRow(win[s - from + j], r, fw)); for (let d = 0; d <= 300; d++) { if (fits(op.row - d)) return op.row - d; if (d && fits(op.row + d)) return op.row + d; } return -1; };
    const at = near(full);
    if (at < 0) {
      const after = full.map((r, i) => { const o = (r || []).slice(); op.values[i].forEach((v, j) => { if (v !== null && v !== undefined) o[op.col + j - fc] = v; }); return o; });
      if (near(after) >= 0) return { state: 'done', note: 'already there' };
      return { state: 'conflict', note: 'rows changed in the sheet before the change was sent' };
    }
    if (at !== op.row) say('found ' + op.sheet + ' rows ' + op.row + ' at ' + at);
    await put(op, at, op.values);
    return { state: 'done', note: at !== op.row ? 'row ' + op.row + ' -> ' + at : '' };
  }

  // one line's attendance of a date: the new rows in, every other row of that line + date out
  async function doLine(op) {
    const M = op.match, cols = writes(op), n = op.values.length, W = Math.max(M.cDate, M.cDept, M.cOt || 0, ...cols);
    const dates = await read(op.ssId, op.sheet, 1, M.cDate, '', M.cDate);
    let end = dates.length; while (end > 0 && blank((dates[end - 1] || [])[0])) end--;
    let lo = -1; for (let i = 0; i < end; i++) if (dayOf((dates[i] || [])[0]) === M.date) { lo = i; break; }
    const from = Math.max(1, Math.min(lo < 0 ? end : lo + 1, end - 1));
    const win = await read(op.ssId, op.sheet, from, 1, '', W), at0 = (r, c) => (r || [])[c - 1];
    const hasData = (r) => (cols.length ? cols : [M.cDate, M.cDept]).some((c) => !emptyish(at0(r, c)));
    let k = win.length - 1; while (k >= 0 && !hasData(win[k])) k--;
    const last = Math.max(end, k < 0 ? 0 : from + k), rows = [];
    win.forEach((r, i) => {
      if (dayOf(at0(r, M.cDate)) !== M.date || String(at0(r, M.cDept) === undefined || at0(r, M.cDept) === null ? '' : at0(r, M.cDept)).trim() !== M.dept) return;
      if (M.cOt && /night/i.test(String(at0(r, M.cOt) || '')) !== !!M.night) return;
      rows.push(from + i);
    });
    // each new row that is in the sheet already keeps its row (a send cut off after the write; nothing changed)
    const keep = {}; let found = 0;
    op.values.forEach((v) => { const r = rows.find((x) => !keep[x] && rowIs(win[x - from], 1, v, op.col, cols)); if (r) { keep[r] = 1; found++; } });
    let note = '';
    let gone = rows;
    if (n && found === n) { gone = rows.filter((x) => !keep[x]); note = 'already there'; }
    else if (n) { await put(op, last + 1, op.values); note = 'row ' + (last + 1); }
    if (gone.length) {
      const sid = await sheetIdOf(op.ssId, op.sheet);
      await api.batchUpdate(op.ssId, gone.slice().sort((a, b) => b - a).map((x) => ({ deleteDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: x - 1, endIndex: x } } })));
      note += (note ? ', ' : '') + gone.length + ' old rows out';
    }
    return { state: 'done', note };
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
      const fits = (s) => s >= from && !taken[s] && old.every((r, j) => (emptyRow(r) ? emptyRow(win[s - from + j]) : sameRow(win[s - from + j], r, w)));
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
    if (op.kind === 'line') return doLine(op);
    if (op.kind === 'appendRows') return { state: 'done', note: 'rows are added when a write needs them' };
    if (op.kind === 'append') { await api.append(op.ssId, op.range, op.values, op.input || 'RAW'); return { state: 'done' }; }
    return { state: 'skipped', note: 'unknown change ' + op.kind };
  }

  // sends what is waiting (oldest first); returns what happened. A sheet whose change failed waits (order matters).
  // Up to `limit` sends, looked for in a wide window: the changes of a sheet that waits never hold back the other
  // sheets (19 Dec 2026: 76 waiting OT att changes filled the first 40 and karigar att saves were not sent)
  async function flush(limit) {
    const max = limit || 40, list = store.outNext(Math.max(400, max * 10)), blocked = {}, out = [], touched = {};
    let sends = 0;
    // a line saved again while the first save still waited: only the newest one is written
    const lineKey = (op) => (op.kind === 'line' ? [op.ssId, op.sheet, op.match.date, op.match.dept, op.match.night].join('|') : ''), newest = {};
    list.forEach((it) => { const k = lineKey(it.op); if (k) newest[k] = it.id; });
    for (let i = 0; i < list.length; i++) {
      const it = list[i], op = it.op, key = op.ssId + '|' + op.sheet;
      if (blocked[key]) continue;
      if (op.kind === 'line' && newest[lineKey(op)] !== it.id) { store.outMark(it.id, 'done', 'a newer save of this line follows'); continue; }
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
