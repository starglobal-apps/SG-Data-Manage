// store.js — the workbook (app sheets + source-sheet copies) kept in the Durable Object's SQLite.
// A sheet is stored as chunks of CHUNK rows (JSON), so a save writes only the chunks from the first changed row on
// (free plan: 100 000 rows written a day). Also: script properties, the cache entries that must survive a restart
// (request ids, tokens) and the outbox of changes still to be sent to the real Google Sheets.
// sql: { exec(query, ...bindings) -> cursor with toArray() / one() }  (Durable Object ctx.storage.sql, or a node fake)

export const CHUNK = 250;

// Dates survive the trip (JSON alone would turn them into text)
function enc(rows) {
  return JSON.stringify(rows, function (k, v) { const o = this[k]; return o instanceof Date ? { $d: o.getTime() } : v; });
}
function dec(text) {
  return JSON.parse(text, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) && typeof v.$d === 'number' && Object.keys(v).length === 1 ? new Date(v.$d) : v));
}

export function createStore(sql) {
  const all = (q, ...a) => sql.exec(q, ...a).toArray();
  const run = (q, ...a) => { sql.exec(q, ...a); };

  function init() {
    run('CREATE TABLE IF NOT EXISTS sheets (ss TEXT NOT NULL, name TEXT NOT NULL, sid INTEGER, max_rows INTEGER, max_cols INTEGER, nrows INTEGER, ord INTEGER, at INTEGER, PRIMARY KEY (ss, name))');
    run('CREATE TABLE IF NOT EXISTS chunks (ss TEXT NOT NULL, name TEXT NOT NULL, i INTEGER NOT NULL, rows TEXT NOT NULL, PRIMARY KEY (ss, name, i))');
    run('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, exp INTEGER)');
    run('CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, op TEXT NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, err TEXT, done_at INTEGER)');
    run('CREATE INDEX IF NOT EXISTS outbox_state ON outbox (state, id)');
  }

  function names(ss) { return all('SELECT name FROM sheets WHERE ss = ? ORDER BY ord, name', ss).map((r) => r.name); }
  function meta(ss, name) { return all('SELECT sid, max_rows, max_cols, nrows, at FROM sheets WHERE ss = ? AND name = ?', ss, name)[0] || null; }
  function load(ss, name) {
    const m = meta(ss, name);
    if (!m) return null;
    const data = [];
    for (const c of all('SELECT i, rows FROM chunks WHERE ss = ? AND name = ? ORDER BY i', ss, name)) {
      const rows = dec(c.rows), base = c.i * CHUNK;
      for (let j = 0; j < rows.length; j++) data[base + j] = rows[j];
    }
    data.length = Math.max(data.length, m.nrows || 0);
    return { data, maxRows: m.max_rows, maxCols: m.max_cols, id: m.sid };
  }
  // writes the sheet from row index `from` (0-based) on; returns the number of chunks written
  function save(ss, sh, from) {
    const data = sh._data || [];
    let n = data.length; while (n > 0 && !data[n - 1]) n--;
    const total = Math.ceil(n / CHUNK), first = Math.max(0, Math.floor((from || 0) / CHUNK)), cur = {};
    all('SELECT i, rows FROM chunks WHERE ss = ? AND name = ? AND i >= ?', ss, sh.name, first).forEach((c) => { cur[c.i] = c.rows; });
    let wrote = 0;
    for (let i = first; i < total; i++) {
      const rows = data.slice(i * CHUNK, Math.min(n, (i + 1) * CHUNK)).map((r) => r || null), t = enc(rows);
      if (cur[i] === t) continue;   // written only where it differs (MASTER DATA is built whole every 10 min)
      run('INSERT INTO chunks (ss, name, i, rows) VALUES (?, ?, ?, ?) ON CONFLICT (ss, name, i) DO UPDATE SET rows = excluded.rows', ss, sh.name, i, t);
      wrote++;
    }
    if (Object.keys(cur).some((i) => +i >= total)) run('DELETE FROM chunks WHERE ss = ? AND name = ? AND i >= ?', ss, sh.name, total);
    const ord = (all('SELECT ord FROM sheets WHERE ss = ? AND name = ?', ss, sh.name)[0] || {}).ord;
    run('INSERT INTO sheets (ss, name, sid, max_rows, max_cols, nrows, ord, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ss, name) DO UPDATE SET sid = excluded.sid, max_rows = excluded.max_rows, max_cols = excluded.max_cols, nrows = excluded.nrows, at = excluded.at',
      ss, sh.name, sh.id, sh.maxRows, sh.maxCols, n, ord === undefined || ord === null ? names(ss).length : ord, Date.now());
    return wrote;
  }
  function drop(ss, name) { run('DELETE FROM chunks WHERE ss = ? AND name = ?', ss, name); run('DELETE FROM sheets WHERE ss = ? AND name = ?', ss, name); }

  // whole rows straight in (the first copy of a sheet / a sync of one part); rows: array, from: 0-based row index
  function putRows(ss, name, from, rows, opts) {
    const m = meta(ss, name);
    const first = Math.floor(from / CHUNK), last = Math.floor((from + rows.length - 1) / CHUNK);
    let wrote = 0;
    for (let i = first; i <= last && rows.length; i++) {
      const cur = all('SELECT rows FROM chunks WHERE ss = ? AND name = ? AND i = ?', ss, name, i)[0];
      const arr = cur ? dec(cur.rows) : [];
      for (let r = Math.max(from, i * CHUNK); r < Math.min(from + rows.length, (i + 1) * CHUNK); r++) arr[r - i * CHUNK] = rows[r - from];
      for (let k = 0; k < arr.length; k++) if (arr[k] === undefined) arr[k] = null;
      run('INSERT INTO chunks (ss, name, i, rows) VALUES (?, ?, ?, ?) ON CONFLICT (ss, name, i) DO UPDATE SET rows = excluded.rows', ss, name, i, enc(arr));
      wrote++;
    }
    const nrows = Math.max(m ? m.nrows || 0 : 0, rows.length ? from + rows.length : 0);
    run('INSERT INTO sheets (ss, name, sid, max_rows, max_cols, nrows, ord, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ss, name) DO UPDATE SET nrows = excluded.nrows, at = excluded.at' + (opts && opts.maxRows ? ', max_rows = excluded.max_rows, max_cols = excluded.max_cols, sid = excluded.sid' : ''),
      ss, name, (opts && opts.sid) || Math.floor(Math.random() * 1e9), (opts && opts.maxRows) || 2000, (opts && opts.maxCols) || 30, nrows, names(ss).length, Date.now());
    return wrote;
  }
  // the whole sheet as Google has it now: only chunks that differ are written (free plan: 100 000 rows written a day).
  // Returns the number of chunks written + removed (0 = nothing changed).
  function replaceRows(ss, name, rows, opts) {
    let n = rows.length; while (n > 0 && !rows[n - 1]) n--;
    const total = Math.ceil(n / CHUNK), cur = {};
    all('SELECT i, rows FROM chunks WHERE ss = ? AND name = ?', ss, name).forEach((c) => { cur[c.i] = c.rows; });
    let wrote = 0;
    for (let i = 0; i < total; i++) {
      const t = enc(rows.slice(i * CHUNK, Math.min(n, (i + 1) * CHUNK)).map((r) => r || null));
      if (cur[i] === t) continue;
      run('INSERT INTO chunks (ss, name, i, rows) VALUES (?, ?, ?, ?) ON CONFLICT (ss, name, i) DO UPDATE SET rows = excluded.rows', ss, name, i, t);
      wrote++;
    }
    Object.keys(cur).forEach((i) => { if (+i >= total) wrote++; });
    if (Object.keys(cur).some((i) => +i >= total)) run('DELETE FROM chunks WHERE ss = ? AND name = ? AND i >= ?', ss, name, total);
    const m = meta(ss, name), o = opts || {};
    if (!m || m.nrows !== n || m.max_rows !== o.maxRows || m.max_cols !== o.maxCols || m.sid !== o.sid || wrote) {
      run('INSERT INTO sheets (ss, name, sid, max_rows, max_cols, nrows, ord, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ss, name) DO UPDATE SET sid = excluded.sid, max_rows = excluded.max_rows, max_cols = excluded.max_cols, nrows = excluded.nrows, ord = excluded.ord, at = excluded.at',
        ss, name, o.sid || 0, o.maxRows || 2000, o.maxCols || 30, n, o.ord === undefined ? names(ss).length : o.ord, Date.now());
      if (!wrote && m && (m.nrows !== n || m.max_rows !== o.maxRows || m.max_cols !== o.maxCols)) wrote = 1;
    }
    return wrote;
  }
  // rows from row index from0 on as Google has them now (the rows before stay): only differing chunks written
  function replaceFrom(ss, name, from0, rows, opts) {
    const m = meta(ss, name);
    if (!m) return replaceRows(ss, name, rows, opts);
    const first = Math.floor(from0 / CHUNK), cur = {};
    all('SELECT i, rows FROM chunks WHERE ss = ? AND name = ? AND i >= ?', ss, name, first).forEach((c) => { cur[c.i] = dec(c.rows); });
    const head = (cur[first] || []).slice(0, from0 - first * CHUNK);
    while (head.length < from0 - first * CHUNK) head.push(null);
    const tail = head.concat(rows);
    let n = tail.length; while (n > 0 && !tail[n - 1]) n--;
    const total = first + Math.ceil(n / CHUNK);
    let wrote = 0;
    for (let i = first; i < total; i++) {
      const part = tail.slice((i - first) * CHUNK, Math.min(n, (i - first + 1) * CHUNK)).map((r) => r || null), t = enc(part);
      if (cur[i] && enc(cur[i]) === t) continue;
      run('INSERT INTO chunks (ss, name, i, rows) VALUES (?, ?, ?, ?) ON CONFLICT (ss, name, i) DO UPDATE SET rows = excluded.rows', ss, name, i, t);
      wrote++;
    }
    if (Object.keys(cur).some((i) => +i >= total)) { run('DELETE FROM chunks WHERE ss = ? AND name = ? AND i >= ?', ss, name, total); wrote++; }
    const nrows = first * CHUNK + n;
    if (wrote || m.nrows !== nrows) run('UPDATE sheets SET nrows = ?, at = ?' + (opts && opts.maxRows ? ', max_rows = ' + Number(opts.maxRows) + ', max_cols = ' + Number(opts.maxCols) : '') + ' WHERE ss = ? AND name = ?', nrows, Date.now(), ss, name);
    return wrote;
  }
  // cut the stored sheet to n rows
  function truncate(ss, name, n) {
    const keep = Math.ceil(n / CHUNK);
    run('DELETE FROM chunks WHERE ss = ? AND name = ? AND i >= ?', ss, name, keep);
    if (n % CHUNK && keep > 0) {
      const cur = all('SELECT rows FROM chunks WHERE ss = ? AND name = ? AND i = ?', ss, name, keep - 1)[0];
      if (cur) { const arr = dec(cur.rows).slice(0, n - (keep - 1) * CHUNK); run('UPDATE chunks SET rows = ? WHERE ss = ? AND name = ? AND i = ?', enc(arr), ss, name, keep - 1); }
    }
    run('UPDATE sheets SET nrows = ?, at = ? WHERE ss = ? AND name = ?', n, Date.now(), ss, name);
  }
  function chunkRows(ss, name, i) { const c = all('SELECT rows FROM chunks WHERE ss = ? AND name = ? AND i = ?', ss, name, i)[0]; return c ? dec(c.rows) : null; }

  // ---- key / value (properties, kept cache entries, sync state) ----
  function kvGet(k) { const r = all('SELECT v, exp FROM kv WHERE k = ?', k)[0]; if (!r) return null; if (r.exp && r.exp < Date.now()) { run('DELETE FROM kv WHERE k = ?', k); return null; } return r.v; }
  function kvPut(k, v, ttlSec) { run('INSERT INTO kv (k, v, exp) VALUES (?, ?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v, exp = excluded.exp', k, String(v), ttlSec ? Date.now() + ttlSec * 1000 : null); }
  function kvDel(k) { run('DELETE FROM kv WHERE k = ?', k); }
  function kvPrefix(p) { return all('SELECT k, v FROM kv WHERE k >= ? AND k < ?', p, p + '￿'); }
  function kvPurge() { run('DELETE FROM kv WHERE exp IS NOT NULL AND exp < ?', Date.now()); }

  // ---- outbox ----
  function outAdd(op) { run('INSERT INTO outbox (at, op, state) VALUES (?, ?, ?)', Date.now(), JSON.stringify(op), 'new'); }
  // waiting changes, oldest first; wait: a failed one tried less than a minute ago (the sender skips it and its sheet)
  function outNext(limit) { const now = Date.now(); return all("SELECT id, op, tries, state, done_at FROM outbox WHERE state IN ('new', 'retry') ORDER BY id LIMIT ?", limit || 20).map((r) => ({ id: r.id, tries: r.tries, op: JSON.parse(r.op), wait: r.state === 'retry' && r.done_at && now - r.done_at < 60000 })); }
  function outMark(id, state, err) { run('UPDATE outbox SET state = ?, tries = tries + 1, err = ?, done_at = ? WHERE id = ?', state, err ? String(err).slice(0, 500) : null, Date.now(), id); }
  function outCount() { const o = {}; all('SELECT state, COUNT(*) AS n FROM outbox GROUP BY state').forEach((r) => { o[r.state] = r.n; }); return o; }
  function outPurge(days) { run("DELETE FROM outbox WHERE state = 'done' AND done_at < ?", Date.now() - (days || 7) * 86400000); }

  return { init, names, meta, load, save, drop, putRows, replaceRows, replaceFrom, truncate, chunkRows, kvGet, kvPut, kvDel, kvPrefix, kvPurge, outAdd, outNext, outMark, outCount, outPurge, all, run };
}

// node tests: the Durable Object SQL API on node:sqlite
export function nodeSql(DatabaseSync) {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec(q, ...a) {
      const st = db.prepare(q), isRead = /^\s*(select|pragma)/i.test(q);
      const rows = isRead ? st.all(...a) : (st.run(...a), []);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}
