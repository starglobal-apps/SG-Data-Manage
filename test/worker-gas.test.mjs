// Tests of the Cloudflare runtime of the gas code (cloudflare/src/gas/*). Run from the repo root:
//   node test/worker-gas.test.mjs      (expects '0 FAIL')
// The phone flows themselves: BACKEND=do node test/harness.js (the 154 harness checks on this runtime).
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createGoogle } from '../cloudflare/src/gas/google.js';
import { createGas } from '../cloudflare/src/gas/bundle.js';

const RESULTS = [];
const check = (name, ok, info) => RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (!ok && info !== undefined ? ' -> ' + JSON.stringify(info).slice(0, 600) : ''));

// ---------- 1. the bundle is made from today's gas/ ----------
let fresh = true; try { execFileSync('node', ['cloudflare/build-gas.mjs', '--check'], { stdio: 'pipe' }); } catch (e) { fresh = false; }
check('bundle.js made from the current gas/*.js + overrides.js (else: node cloudflare/build-gas.mjs)', fresh);

// ---------- 2. runAllImport (one column at a time) writes the same MASTER DATA as the original ----------
const KEYS = ['ATT', 'STITCH117', 'PACKING', 'ENDLINE', 'LOADING', 'ALLORDER', 'COST', 'PLAN', 'CUTTING'];
const ids = {}; KEYS.forEach((k) => { ids[k] = 'S_' + k; });
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
function fill(G, jobs) {
  const app = G.APP; const md = app.insertSheet('MASTER DATA'); md.maxCols = 14; md.maxRows = 50;
  md.data[2] = ['old', 'old', 'old', 'old', 'old', 'old', 'old', 'old', 'old', 'old', 'old', 'old', 'x', 'y'];   // old rows to clear
  for (let i = 3; i < 40; i++) md.data[i] = Array(14).fill('stale' + i);
  seed = 7;
  const made = {};
  for (const j of jobs) {
    const k = ids[j.srcKey] + '|' + j.srcSheet; if (made[k]) continue; made[k] = 1;
    const sh = G.ssById(ids[j.srcKey]).insertSheet(j.srcSheet); sh.maxCols = 130; sh.maxRows = 900;
    const n = 30 + Math.floor(rnd() * 60);
    for (let r = 0; r < n + j.srcRow; r++) {
      if (rnd() < 0.08) { sh.data[r] = []; continue; }   // blank row
      const row = []; for (let c = 0; c < j.srcCol + j.cols + 2; c++) { const x = rnd(); row.push(x < 0.15 ? '' : x < 0.4 ? Math.floor(x * 1000) : x < 0.5 ? null : ('  v' + Math.floor(x * 1e6) + ' ')); }
      sh.data[r] = row;
    }
  }
}
// original: the gas files on the Google services of google.js (no overrides)
const G1 = createGoogle({ tz: 'Asia/Kolkata' });
const ctx = vm.createContext(Object.assign({}, G1.services));
fs.readdirSync('gas').filter((f) => f.endsWith('.js') && f !== 'Sources.js').sort().forEach((f) => vm.runInContext(fs.readFileSync('gas/' + f, 'utf8'), ctx, { filename: f }));
ctx.SOURCE_IDS = ids;
fill(G1, ctx.IMPORT_JOBS);
const log1 = ctx.runAllImport();
// bundle with the override
const G2 = createGoogle({ tz: 'Asia/Kolkata' });
const released = [];
const gas = createGas({ services: G2.services, SOURCE_IDS: ids, hooks: { release: (id, n) => released.push(id + '|' + n) } });
fill(G2, gas.get('IMPORT_JOBS'));
const log2 = gas.get('runAllImport')();
const norm = (sh) => JSON.stringify(Array.from(sh.rows, (r) => Array.from(r || [], (v) => (v === undefined || v === null ? '' : v))).map((r) => { let i = r.length; while (i && r[i - 1] === '') i--; return r.slice(0, i); }).filter((r, i, a) => i < a.length));
const a = norm(G1.APP.getSheetByName('MASTER DATA')), b = norm(G2.APP.getSheetByName('MASTER DATA'));
let at = 0; while (at < a.length && a[at] === b[at]) at++;
check('runAllImport column by column = original MASTER DATA (' + G1.APP.getSheetByName('MASTER DATA').getLastRow() + ' rows)', a === b && a.length > 1000, { at, a: a.slice(at - 80, at + 80), b: b.slice(at - 80, at + 80) });
check('runAllImport: no READ FAIL, each source dropped from memory after use', !/FAIL/.test(log2) && released.length >= 11, { log2, released });
check('runAllImport: the original log had no READ FAIL either', !/FAIL/.test(log1), log1);

// ---------- 3. a sheet not read yet: its real size, and rows added to it stay after it is read (21 Dec 2026) ----------
{
  const stored = { data: [['h'], ['a'], ['b']], maxRows: 5, maxCols: 3, id: 77 };
  const G = createGoogle({ tz: 'Asia/Kolkata', names: (ss) => (ss === 'APP' ? ['MASTER DATA'] : []), load: (ss, n) => (ss === 'APP' && n === 'MASTER DATA' ? JSON.parse(JSON.stringify(stored)) : null),
                           size: (ss, n) => (ss === 'APP' && n === 'MASTER DATA' ? { maxRows: 5, maxCols: 3, id: 77 } : null) });
  const md = G.APP.getSheetByName('MASTER DATA');
  const before = md.getMaxRows();
  md.insertRowsAfter(before, 100);
  let ok = true; try { G.services.Sheets.Spreadsheets.Values.update({ values: [['x'], ['y']] }, 'APP', "'MASTER DATA'!A50:A51", { valueInputOption: 'RAW' }); } catch (e) { ok = String(e.message); }
  check('a sheet not read yet: its stored size (5 rows), rows added stay after it is read (105), a write at row 50 works', before === 5 && md.getMaxRows() === 105 && ok === true, { before, after: md.getMaxRows(), ok });
}

console.log(RESULTS.join('\n'));
console.log('\n' + RESULTS.filter((r) => r.startsWith('FAIL')).length + ' FAIL / ' + RESULTS.length);
