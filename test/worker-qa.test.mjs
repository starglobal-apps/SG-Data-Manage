// Quality photo entry on the Durable Object (cloudflare/src/qa.js): upload in parts, background reading by the AI (a fake
// here), the second (verify) pass, a cut-off answer read again shorter, permissions, approve / reject / retry / delete.
// The gas rules themselves are tested in test/harness.js (test 45). Run: node test/worker-qa.test.mjs  ('0 FAIL')
import { DatabaseSync } from 'node:sqlite';
import { nodeSql } from '../cloudflare/src/gas/store.js';
import { createQa, QA_ACTIONS } from '../cloudflare/src/qa.js';

const RESULTS = [];
const check = (name, ok, info) => RESULTS.push((ok ? 'PASS ' : 'FAIL ') + name + (!ok && info !== undefined ? ' -> ' + JSON.stringify(info).slice(0, 500) : ''));

const USERS = { tq: { user_id: 'U1', name: 'Quality Sup', role: 'Quality Supervisor', factory: '666' }, tq2: { user_id: 'U2', name: 'Other QS', role: 'Quality Supervisor', factory: '666' },
  tm: { user_id: 'M1', name: 'Quality Mgr', role: 'Quality Manager', factory: '' }, ta: { user_id: 'A1', name: 'Admin', role: 'Admin', factory: '666' }, tr: { user_id: 'R1', name: 'Recorder', role: 'Data Collector', factory: '666' } };
const written = [];
let writeFails = false;
const GAS = {
  auth_: (t) => USERS[t] || null,
  qaDue_: () => ({ ok: true, items: [{ module: 'endline', key: 'SL031', left: 16 }] }),
  qaPrompt_: (type, date) => 'PROMPT ' + type + ' ' + date,
  qaShortNote_: () => ' SHORT',
  qaParseJson_: (t) => JSON.parse(t),
  qaVerifyPrompt_: () => 'VERIFY',
  qaVerified_: (raw, ch) => { ch.forEach((c) => { raw.entries[0].rows[0][c.f] = c.to; }); return { raw, changed: ch }; },
  qaShape_: (type, raw, date, fac, changed) => ({ type, date, want: date, factory: fac, changed, parts: { endline: { rows: raw.entries[0].rows, defects: [] }, final: { rows: [], defects: [] } } }),
  qaCheck_: (d) => { const r = d.parts.endline.rows; const musts = r.some((x) => !x.srn) ? 1 : 0, blocks = musts + (r.some((x) => !(x.total > 0)) ? 1 : 0);
    return { draft: d, issues: musts ? [{ lvl: 'block', msg: 'no SRN', must: true }] : (blocks ? [{ lvl: 'block', msg: 'check is 0' }] : []), blocks, musts }; },
  qaWrite_: (d, u) => { if (writeFails) throw new Error('Google busy'); written.push({ d, by: u.name }); return { ok: true, rows: { endline: d.parts.endline.rows.length, final: 0, defects: 0 } }; },
};
const runtime = () => ({ run: (name, ...a) => { if (!GAS[name]) throw new Error('no gas ' + name); return GAS[name](...a); } });
let clock = 1765400000000;
const reads = [];
let script = [];   // what the fake AI answers next
const read = async (images, prompt) => { reads.push({ n: images.length, prompt }); const x = script.shift(); if (x instanceof Error) throw x; return x; };
const ans = (rows) => ({ text: JSON.stringify({ entries: [{ rows }] }), truncated: false });

const sql = nodeSql(DatabaseSync);
const qa = createQa({ sql, runtime, read, now: () => clock });
const call = (tok, action, p) => qa.handle(Object.assign({ token: tok, action }, p || {}));

(async () => {
  check('every qa action is listed for the Durable Object route', ['qa.home', 'qa.new', 'qa.img', 'qa.go', 'qa.approve', 'qa.photo'].every((a) => QA_ACTIONS.has(a)));
  check('no token -> login again', (await call('x', 'qa.home')).error === 'AUTH');
  check('a recorder cannot upload quality photos', (await call('tr', 'qa.new', { type: 'endline', date: '2026-12-10' })).error === 'PERM');
  check('a date is needed', (await call('tq', 'qa.new', { type: 'endline' })).error === 'VAL');
  const qm = await call('tm', 'qa.new', { type: 'final', date: '2026-12-10', factory: '117' });
  check('a Quality Manager can send photos too (any factory), but not approve', qm.ok && (await call('tm', 'qa.approve', { id: qm.id })).error === 'PERM' && (await call('tm', 'qa.del', { id: qm.id })).ok, qm);

  // ---- upload in parts, read in the background (first pass + verify pass) ----
  const n1 = await call('tq', 'qa.new', { type: 'endline', date: '2026-12-10' }), id = n1.id;
  check('qa.new: an id, status Uploading', n1.ok && /^Q/.test(id) && (await call('tq', 'qa.list')).items[0].status === 'Uploading', n1);
  check('another quality supervisor cannot add photos to it', (await call('tq2', 'qa.img', { id, n: 1, b64: 'AAAA' })).error === 'PERM');
  check('a photo too big is refused', (await call('tq', 'qa.img', { id, n: 1, b64: 'A'.repeat(1900001) })).error === 'VAL');
  await call('tq', 'qa.img', { id, n: 1, b64: 'AAAA', mime: 'image/jpeg' });
  await call('tq', 'qa.img', { id, n: 2, b64: 'BBBB', mime: 'image/png' });
  check('qa.go with a missing photo: send again', (await call('tq', 'qa.go', { id, count: 3 })).error === 'VAL');
  const go = await call('tq', 'qa.go', { id, count: 2 });
  check('qa.go: queued, asks for the background reading', go.ok && go.status === 'Queued' && go.kick === true, go);
  check('no more photos once sent', (await call('tq', 'qa.img', { id, n: 3, b64: 'CCCC' })).error === 'STATE');
  script = [ans([{ srn: 'SRN0622B', total: 100, pass: 90 }]), { text: JSON.stringify({ changed: [{ f: 'pass', to: 95 }] }), truncated: false }];
  await qa.work();
  const g1 = await call('ta', 'qa.get', { id });
  check('read: both photos sent with the prompt of its type + date; verify pass applied; Ready for the admin',
    g1.item.status === 'Ready' && reads[0].n === 2 && reads[0].prompt === 'PROMPT endline 2026-12-10' && reads[1].prompt === 'VERIFY' && g1.draft.parts.endline.rows[0].pass === 95 && g1.item.rows === 1, [g1, reads]);
  check('the uploader sees his own upload only; the admin sees all', (await call('tq2', 'qa.list')).items.length === 0 && (await call('ta', 'qa.list')).items.length === 1 && (await call('ta', 'qa.list')).canReview === true);
  check('qa.home: the work due comes with the list', (await call('tq', 'qa.home')).due.items[0].key === 'SL031');
  check('a photo for the review', (await call('ta', 'qa.photo', { id, n: 2 })).mime === 'image/png' && (await call('ta', 'qa.photo', { id, n: 2 })).b64 === 'BBBB');

  // ---- review ----
  check('only the admin approves', (await call('tq', 'qa.approve', { id })).error === 'PERM');
  const d = g1.draft; d.parts.endline.rows[0].total = 0;
  const s1 = await call('ta', 'qa.save', { id, draft: d });
  check('qa.save: the corrected draft checked again and kept', s1.ok && s1.blocks === 1 && (await call('ta', 'qa.get', { id })).draft.parts.endline.rows[0].total === 0, s1);
  const a1 = await call('ta', 'qa.approve', { id, draft: d });
  check('a red issue: approve only with "anyway"', a1.error === 'BLOCK' && !written.length, a1);
  d.parts.endline.rows[0].srn = '';
  check('a must issue (no SRN): never approved, not even anyway', (await call('ta', 'qa.approve', { id, draft: d, force: true })).error === 'MUST' && !written.length);
  d.parts.endline.rows[0].srn = 'SRN0622B'; d.parts.endline.rows[0].total = 100;
  writeFails = true;
  const a2 = await call('ta', 'qa.approve', { id, draft: d });
  check('writing failed: stays Ready to approve again', !a2.ok && (await call('ta', 'qa.get', { id })).item.status === 'Ready', a2);
  writeFails = false;
  const a3 = await call('ta', 'qa.approve', { id, draft: d });
  check('approved: written once by the admin, status Approved, the uploader is told', a3.ok && written.length === 1 && written[0].by === 'Admin' && a3.notify[0].to[0] === 'U1' &&
    (await call('tq', 'qa.list')).items[0].status === 'Approved' && /Endline 1 rows/.test((await call('tq', 'qa.list')).items[0].result), a3);
  check('approved twice? no', (await call('ta', 'qa.approve', { id, draft: d })).error === 'STATE' && written.length === 1);
  check('the uploader cannot delete an approved upload', (await call('tq', 'qa.del', { id })).error === 'STATE');

  // ---- a cut-off answer is read again shorter; a failed reading can be retried; reject; delete ----
  const n2 = await call('tq', 'qa.new', { type: 'quality', date: '2026-12-10' });
  await call('tq', 'qa.img', { id: n2.id, n: 1, b64: 'AAAA' }); await call('tq', 'qa.go', { id: n2.id });
  reads.length = 0;
  script = [{ text: '{"entries":[{"rows":[', truncated: true }, ans([{ srn: 'SRN0620A', total: 5, pass: 5 }]), new Error('verify failed')];
  await qa.work();
  check('cut off: asked again with the short note; a failed verify pass is skipped', reads.length === 3 && / SHORT$/.test(reads[1].prompt) && (await call('ta', 'qa.get', { id: n2.id })).item.status === 'Ready', reads.map((r) => r.prompt));
  const rj = await call('ta', 'qa.reject', { id: n2.id, reason: 'Photo 2 is blurred' });
  check('reject: reason kept, the uploader told', rj.ok && rj.notify[0].to[0] === 'U1' && (await call('tq', 'qa.get', { id: n2.id })).item.result === 'Photo 2 is blurred', rj);
  check('a reject needs a reason', (await call('ta', 'qa.reject', { id: n2.id, reason: ' ' })).error === 'VAL');
  script = [new Error('AI busy (rate limit) — try again in a few minutes')];
  await call('tq', 'qa.retry', { id: n2.id }); await qa.work();
  const f = await call('tq', 'qa.get', { id: n2.id });
  check('the AI failed: Read failed with the reason, can be retried', f.item.status === 'Read failed' && /rate limit/.test(f.item.err), f.item);
  script = [ans([{ srn: 'SRN0620A', total: 5, pass: 5 }]), { text: '{"changed":[]}', truncated: false }];
  await call('tq', 'qa.retry', { id: n2.id }); await qa.work();
  check('retried: Ready', (await call('tq', 'qa.get', { id: n2.id })).item.status === 'Ready');
  check('the uploader deletes it: photos gone too', (await call('tq', 'qa.del', { id: n2.id })).ok && sql.exec('SELECT COUNT(*) AS c FROM qa_img WHERE id = ?', n2.id).toArray()[0].c === 0 && (await call('tq', 'qa.get', { id: n2.id })).error === 'GONE');

  // ---- a reading stuck (the object slept) is taken again after 10 minutes; old uploads go after 45 days ----
  const n3 = await call('tq', 'qa.new', { type: 'final', date: '2026-12-10' });
  await call('tq', 'qa.img', { id: n3.id, n: 1, b64: 'AAAA' }); await call('tq', 'qa.go', { id: n3.id });
  sql.exec("UPDATE qa_inbox SET status = 'Reading', read_at = ? WHERE id = ?", clock, n3.id);
  script = [ans([{ srn: 'SRN0620A', total: 5, pass: 5 }]), { text: '{"changed":[]}', truncated: false }];
  await qa.work();
  check('a reading started just now is left alone', (await call('tq', 'qa.get', { id: n3.id })).item.status === 'Reading');
  clock += 11 * 60000; await qa.work();
  check('stuck for 10+ minutes: read again', (await call('tq', 'qa.get', { id: n3.id })).item.status === 'Ready');
  clock += 46 * 86400000;
  check('45 days later: removed with the photos', qa.purge() === 2 && sql.exec('SELECT COUNT(*) AS c FROM qa_img').toArray()[0].c === 0);

  console.log(RESULTS.join('\n'));
  console.log('\n' + RESULTS.filter((r) => r.startsWith('FAIL')).length + ' FAIL / ' + RESULTS.length);
})();
