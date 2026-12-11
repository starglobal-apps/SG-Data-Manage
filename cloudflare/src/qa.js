// qa.js — quality entry from photos on the Durable Object (user, 11 Dec 2026; rules: gas/Quality.js).
// A Quality Incharge / Supervisor makes an upload (qa.new), sends its photos one per call (qa.img+, small requests: the
// Worker never parses a big body) and queues it (qa.go). The AI (Claude) reads it in the background (work(): right away,
// and again from the 5-min alarm if the object was put to sleep): first pass + a digit-by-digit second pass, then the
// gas code shapes and checks the draft. The admin opens it in Approve → Quality, corrects cells, approves: the rows go to
// the QMS sheets through the outbox like every other save. Photos and drafts live only here (SQLite), 45 days.
import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-opus-5-5';
const MAX_IMAGES = 20, MAX_IMG_B64 = 1900000, STUCK_MS = 10 * 60000, KEEP_MS = 45 * 86400000, VERIFY_BUDGET_MS = 150000;
const REVIEW_ROLES = ['Admin'];
const UPLOAD_ROLES = ['Quality Manager', 'Quality Incharge', 'Quality Supervisor', 'Admin', 'Manager'];
export const QA_ACTIONS = new Set(['qa.home', 'qa.list', 'qa.get', 'qa.photo', 'qa.new', 'qa.img', 'qa.go', 'qa.save', 'qa.approve', 'qa.reject', 'qa.retry', 'qa.del']);

// the Claude call: photos + prompt -> { text, truncated }. Server-side fallback on a policy decline (default routing).
export function claudeReader(env) {
  return async function read(images, prompt) {
    if (!env.ANTHROPIC_API_KEY) throw new Error('AI key not set on the server (Cloudflare secret ANTHROPIC_API_KEY)');
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const content = images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime || 'image/jpeg', data: im.b64 } }));
    content.push({ type: 'text', text: prompt });
    const stream = client.beta.messages.stream({
      model: MODEL, max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'medium' },
      messages: [{ role: 'user', content }],
    });
    let msg;
    try { msg = await stream.finalMessage(); } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new Error('AI key not accepted — check ANTHROPIC_API_KEY');
      if (e instanceof Anthropic.RateLimitError) throw new Error('AI busy (rate limit) — try again in a few minutes');
      if (e instanceof Anthropic.BadRequestError) throw new Error('AI refused the request: ' + String(e.message || '').slice(0, 200));
      if (e instanceof Anthropic.APIError) throw new Error('AI error ' + (e.status || '') + ': ' + String(e.message || '').slice(0, 200));
      throw e;
    }
    if (msg.stop_reason === 'refusal') throw new Error('The AI declined to read these photos');
    const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { text, truncated: msg.stop_reason === 'max_tokens' };
  };
}

export function createQa({ sql, runtime, read, now = () => Date.now() }) {
  const all = (q, ...a) => sql.exec(q, ...a).toArray();
  const run = (q, ...a) => { sql.exec(q, ...a); };
  run('CREATE TABLE IF NOT EXISTS qa_inbox (id TEXT PRIMARY KEY, at INTEGER NOT NULL, by_id TEXT, by_name TEXT, factory TEXT, type TEXT, date TEXT, status TEXT NOT NULL, nimg INTEGER NOT NULL DEFAULT 0, draft TEXT, issues TEXT, blocks INTEGER DEFAULT 0, musts INTEGER DEFAULT 0, err TEXT, tries INTEGER NOT NULL DEFAULT 0, read_at INTEGER, rev_by TEXT, rev_at INTEGER, result TEXT)');
  run('CREATE INDEX IF NOT EXISTS qa_inbox_status ON qa_inbox (status, at)');
  run('CREATE TABLE IF NOT EXISTS qa_img (id TEXT NOT NULL, n INTEGER NOT NULL, mime TEXT, b64 TEXT NOT NULL, PRIMARY KEY (id, n))');
  const gas = (name, ...args) => runtime().run(name, ...args);
  const fail = (error, message) => ({ ok: false, error, message });
  const one = (id) => all('SELECT * FROM qa_inbox WHERE id = ?', String(id || ''))[0] || null;
  const canReview = (u) => REVIEW_ROLES.indexOf(String(u.role || '')) >= 0;
  const mine = (u, r) => String(r.by_id) === String(u.user_id);
  const meta = (r) => {
    let rows = 0, defects = 0;
    if (r.draft) { try { const d = JSON.parse(r.draft); ['endline', 'final'].forEach((m) => { const p = (d.parts || {})[m] || {}; rows += (p.rows || []).length; defects += (p.defects || []).length; }); } catch (e) {} }
    return { id: r.id, at: r.at, by: r.by_name, byId: r.by_id, factory: r.factory, type: r.type, date: r.date, status: r.status, nimg: r.nimg,
             rows, defects, blocks: r.blocks || 0, musts: r.musts || 0, err: r.err || '', revBy: r.rev_by || '', revAt: r.rev_at || 0, result: r.result || '' };
  };
  let busy = null;

  // ---------- background reading ----------
  function next() {
    return all("SELECT * FROM qa_inbox WHERE status = 'Queued' OR (status = 'Reading' AND read_at < ?) ORDER BY at LIMIT 1", now() - STUCK_MS)[0] || null;
  }
  async function readOne(r) {
    run("UPDATE qa_inbox SET status = 'Reading', read_at = ?, tries = tries + 1, err = NULL WHERE id = ?", now(), r.id);
    const t0 = now();
    try {
      const images = all('SELECT mime, b64 FROM qa_img WHERE id = ? ORDER BY n', r.id);
      if (!images.length) throw new Error('No photos');
      let res = await read(images, gas('qaPrompt_', r.type, r.date, r.factory)), raw = null;
      try { if (res.truncated) throw new Error('cut'); raw = gas('qaParseJson_', res.text); }
      catch (e) { res = await read(images, gas('qaPrompt_', r.type, r.date, r.factory) + gas('qaShortNote_')); raw = gas('qaParseJson_', res.text); }
      let changed = [];
      if (now() - t0 < VERIFY_BUDGET_MS) {
        try { const v = await read(images, gas('qaVerifyPrompt_', raw)); const vr = gas('qaVerified_', raw, (gas('qaParseJson_', v.text) || {}).changed || []); raw = vr.raw; changed = vr.changed; } catch (e) {}
      }
      const chk = gas('qaCheck_', gas('qaShape_', r.type, raw, r.date, r.factory, changed));
      if (!one(r.id)) return;   // deleted while reading
      run("UPDATE qa_inbox SET status = 'Ready', draft = ?, issues = ?, blocks = ?, musts = ?, err = NULL WHERE id = ?",
        JSON.stringify(chk.draft), JSON.stringify(chk.issues), chk.blocks, chk.musts, r.id);
    } catch (e) {
      run("UPDATE qa_inbox SET status = 'Read failed', err = ? WHERE id = ?", String((e && e.message) || e).slice(0, 300), r.id);
    }
  }
  function work() {
    if (busy) return busy;
    busy = (async () => { for (let i = 0; i < 20; i++) { const r = next(); if (!r) break; await readOne(r); } })().finally(() => { busy = null; });
    return busy;
  }
  function purge() {
    const old = all('SELECT id FROM qa_inbox WHERE at < ?', now() - KEEP_MS);
    old.forEach((r) => { run('DELETE FROM qa_img WHERE id = ?', r.id); run('DELETE FROM qa_inbox WHERE id = ?', r.id); });
    return old.length;
  }

  // ---------- phone calls ----------
  async function handle(req) {
    const user = gas('auth_', req.token);
    if (!user) return fail('AUTH', 'Session ended — log in again');
    const a = String(req.action || ''), rev = canReview(user);
    if (a === 'qa.home' || a === 'qa.list') {
      const rows = rev ? all('SELECT * FROM qa_inbox ORDER BY at DESC LIMIT 200') : all('SELECT * FROM qa_inbox WHERE by_id = ? ORDER BY at DESC LIMIT 100', String(user.user_id));
      const out = { ok: true, canReview: rev, canUpload: UPLOAD_ROLES.indexOf(String(user.role || '')) >= 0, items: rows.map(meta) };
      if (a === 'qa.home') out.due = gas('qaDue_', req, user);
      return out;
    }
    if (a === 'qa.new') {
      if (UPLOAD_ROLES.indexOf(String(user.role || '')) < 0) return fail('PERM', 'Only Quality Manager / Incharge / Supervisor');
      const type = ['endline', 'final', 'quality'].indexOf(String(req.type)) >= 0 ? String(req.type) : 'quality';
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.date || '')) ? String(req.date) : '';
      if (!date) return fail('VAL', 'Select the date of the sheets');
      const id = 'Q' + now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
      const fac = String(req.factory || user.factory || '').replace(/\D/g, '');
      run("INSERT INTO qa_inbox (id, at, by_id, by_name, factory, type, date, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'Uploading')", id, now(), String(user.user_id), String(user.name || ''), fac ? 'FAC' + fac : '', type, date);
      return { ok: true, id };
    }
    const r = one(req.id);
    if (!r) return fail('GONE', 'Not found — it may have been deleted');
    if (!rev && !mine(user, r)) return fail('PERM', 'Not yours');
    if (a === 'qa.img') {
      if (r.status !== 'Uploading') return fail('STATE', 'Already sent');
      const n = Number(req.n) || 0, b64 = String(req.b64 || ''), mime = /^image\/(jpeg|png|webp)$/.test(String(req.mime)) ? String(req.mime) : 'image/jpeg';
      if (n < 1 || n > MAX_IMAGES) return fail('VAL', 'At most ' + MAX_IMAGES + ' photos');
      if (!b64 || b64.length > MAX_IMG_B64) return fail('VAL', 'Photo too big');
      run('INSERT INTO qa_img (id, n, mime, b64) VALUES (?, ?, ?, ?) ON CONFLICT (id, n) DO UPDATE SET mime = excluded.mime, b64 = excluded.b64', r.id, n, mime, b64);
      run('UPDATE qa_inbox SET nimg = (SELECT COUNT(*) FROM qa_img WHERE id = ?) WHERE id = ?', r.id, r.id);
      return { ok: true, n };
    }
    if (a === 'qa.go') {
      if (r.status !== 'Uploading') return { ok: true, status: r.status };
      const n = all('SELECT COUNT(*) AS c FROM qa_img WHERE id = ?', r.id)[0].c;
      if (!n) return fail('VAL', 'No photo received');
      if (req.count && Number(req.count) !== n) return fail('VAL', 'Only ' + n + ' of ' + req.count + ' photos arrived — send again');
      run("UPDATE qa_inbox SET status = 'Queued', nimg = ? WHERE id = ?", n, r.id);
      return { ok: true, status: 'Queued', kick: true };
    }
    if (a === 'qa.get') {
      return { ok: true, item: meta(r), draft: r.draft ? JSON.parse(r.draft) : null, issues: r.issues ? JSON.parse(r.issues) : [] };
    }
    if (a === 'qa.photo') {
      const im = all('SELECT mime, b64 FROM qa_img WHERE id = ? AND n = ?', r.id, Number(req.n) || 0)[0];
      return im ? { ok: true, n: Number(req.n), mime: im.mime, b64: im.b64 } : fail('GONE', 'No such photo');
    }
    if (a === 'qa.retry') {
      if (['Read failed', 'Ready', 'Rejected'].indexOf(r.status) < 0) return fail('STATE', 'Cannot read again now (' + r.status + ')');
      run("UPDATE qa_inbox SET status = 'Queued', err = NULL, result = NULL WHERE id = ?", r.id);
      return { ok: true, status: 'Queued', kick: true };
    }
    if (a === 'qa.del') {
      if (r.status === 'Approved' && !rev) return fail('STATE', 'Already approved');
      if (r.status === 'Saving') return fail('STATE', 'Being saved');
      run('DELETE FROM qa_img WHERE id = ?', r.id); run('DELETE FROM qa_inbox WHERE id = ?', r.id);
      return { ok: true };
    }
    // ---------- admin ----------
    if (!rev) return fail('PERM', 'Admin only');
    if (a === 'qa.save' || a === 'qa.approve') {
      if (r.status !== 'Ready') return fail('STATE', 'Not open for approval (' + r.status + ')');
      const chk = gas('qaCheck_', req.draft || (r.draft ? JSON.parse(r.draft) : {}));
      run('UPDATE qa_inbox SET draft = ?, issues = ?, blocks = ?, musts = ? WHERE id = ?', JSON.stringify(chk.draft), JSON.stringify(chk.issues), chk.blocks, chk.musts, r.id);
      if (a === 'qa.save') return { ok: true, draft: chk.draft, issues: chk.issues, blocks: chk.blocks, musts: chk.musts };
      if (chk.musts) return Object.assign(fail('MUST', chk.issues.filter((x) => x.must)[0].msg), { draft: chk.draft, issues: chk.issues });
      if (chk.blocks && !req.force) return Object.assign(fail('BLOCK', chk.blocks + ' red issue(s) — correct them or approve anyway'), { draft: chk.draft, issues: chk.issues, blocks: chk.blocks });
      run("UPDATE qa_inbox SET status = 'Saving' WHERE id = ? AND status = 'Ready'", r.id);
      let res;
      try { res = gas('qaWrite_', chk.draft, user); } catch (e) { res = fail('SERVER', String((e && e.message) || e)); }
      if (!res || !res.ok) { run("UPDATE qa_inbox SET status = 'Ready' WHERE id = ?", r.id); return res || fail('SERVER', 'Not saved'); }
      const n = res.rows || {};
      run("UPDATE qa_inbox SET status = 'Approved', rev_by = ?, rev_at = ?, result = ? WHERE id = ?", String(user.name || ''), now(),
        'Endline ' + (n.endline || 0) + ' rows · Final ' + (n.final || 0) + ' rows · ' + (n.defects || 0) + ' defects', r.id);
      return { ok: true, rows: n, notify: [{ to: [r.by_id], title: 'Quality data approved', body: 'Your ' + r.date + ' quality sheets are in the sheet now', tag: 'qa-' + r.id, url: '#mqa' }] };
    }
    if (a === 'qa.reject') {
      const why = String(req.reason || '').trim();
      if (!why) return fail('VAL', 'Write the reason');
      if (['Ready', 'Read failed'].indexOf(r.status) < 0) return fail('STATE', 'Cannot reject now (' + r.status + ')');
      run("UPDATE qa_inbox SET status = 'Rejected', rev_by = ?, rev_at = ?, result = ? WHERE id = ?", String(user.name || ''), now(), why.slice(0, 300), r.id);
      return { ok: true, notify: [{ to: [r.by_id], title: 'Quality photos sent back', body: r.date + ': ' + why.slice(0, 120), tag: 'qa-' + r.id, url: '#mqa' }] };
    }
    return fail('NO_ACTION', 'Unknown action: ' + a);
  }

  return { handle, work, purge, busy: () => busy };
}
