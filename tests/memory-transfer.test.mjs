// setup --join, memory export and memory import: the memory changes place without losing anything.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { journalDirs, sessionSource } from '../lib/journal/paths.mjs';
import { ContractError } from '../lib/errors.mjs';
import { ackCandidate, allCandidates } from '../lib/memory/curation.mjs';
import { eventOf } from '../lib/memory/sync.mjs';
import { exportFile, importFile } from '../lib/memory/transfer.mjs';
import { searchLocal, validateQuery } from '../lib/memory/search.mjs';
import { applySetup, planSetup } from '../lib/setup.mjs';
import { localPartitionDir, openStore } from '../lib/store.mjs';
import { run } from '../lib/cli.mjs';

let home, env, repo;
const binding = { url: 'https://k.example.com', project_id: 'p' };
const store = () => openStore(repo, { env });
const link = () => { mkdirSync(join(repo, '.kairos'), { recursive: true }); writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, ...binding })); };
const note = (id, extra = {}) => store().put({ kind: 'decision', title: `Entrada ${id}`, body: `Texto ${id}`, source: { plugin: 't', id }, ...extra }).entry;
const session = (sid, decision) => store().put({ kind: 'session', title: 'Sesión sin iniciativa: 1 turno(s)', body: decision, session_id: sid, source: sessionSource(sid),
  data: { journal: { fecha: '2026-12-20', runtime: 'claude', decisiones: [decision], pendientes: [] } } }).entry;
const usage = (action, pattern) => assert.throws(action, error => error instanceof ContractError && error.code === 'usage' && pattern.test(error.message));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairos-mem-transfer-'));
  env = { LOCALAPPDATA: join(home, 'local'), XDG_STATE_HOME: join(home, 'state') };
  repo = join(home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
});

test('setup --join brings the memory from before a binding that came by itself', () => {
  const old = note('old'), newer = note('newer');
  store().patch(old.id, { superseded_by: newer.id });
  store().patch(newer.id, { validation_status: 'validated', promoted: 'rule' });
  const same = note('same');
  const before = session('s1', 'Decidimos A.');
  const dirs = journalDirs(repo, env);
  mkdirSync(dirs.prompts, { recursive: true }); mkdirSync(join(dirs.queue, 'outbox'), { recursive: true });
  writeFileSync(join(dirs.prompts, 's2.log'), '{"id":"aa"}\n');
  writeFileSync(join(dirs.queue, 'outbox', 'e1.json'), '{}');
  link();  // git pull
  const after = session('s1', 'Decidimos B.');
  note('same');
  const linked = journalDirs(repo, env);
  mkdirSync(linked.prompts, { recursive: true });
  writeFileSync(join(linked.prompts, 's2.log'), '{"id":"bb"}\n');

  const plan = planSetup(repo, { join: true }, { env });
  assert.deepEqual(plan.changes.map(({ action, entries, sessions_waiting }) => ({ action, entries, sessions_waiting })), [{ action: 'join', entries: 4, sessions_waiting: 2 }]);
  assert.equal(store().index().size, 2);  // the preview changes nothing
  assert.deepEqual(applySetup(plan, { env }).joined, { added: 3, already: 1 });

  const joined = store();
  assert.equal(joined.get(old.id).superseded_by, newer.id);
  assert.deepEqual([joined.get(newer.id).validation_status, joined.get(newer.id).promoted, joined.get(newer.id).created_at], ['validated', 'rule', newer.created_at]);
  assert.equal(joined.get(same.id), null);  // the project already had it
  // Both parts of the session are there, and are two items for Kairos.
  assert.deepEqual([joined.get(before.id).data.journal.decisiones, joined.get(after.id).data.journal.decisiones], [['Decidimos A.'], ['Decidimos B.']]);
  const item = id => eventOf(joined.get(id), { projectId: 'p', version: 1 }).event.item_id;
  assert.notEqual(item(before.id), item(after.id));
  assert.equal(joined.findBySource(sessionSource('s1').plugin, sessionSource('s1').id).id, after.id);
  assert.equal(readFileSync(join(linked.prompts, 's2.log'), 'utf8'), '{"id":"aa"}\n{"id":"bb"}\n');
  assert.ok(existsSync(join(linked.queue, 'outbox', 'e1.json')));
  for (const area of ['store', 'journal']) assert.equal(existsSync(localPartitionDir(repo, env, area)), false);
  assert.equal(applySetup(planSetup(repo, { join: true }, { env }), { env }).status, 'unchanged');
});

test('--join also links the project when it already had memory, and without it setup refuses', () => {
  const mine = note('mine');
  link(); const theirs = note('theirs');
  writeFileSync(join(repo, '.kairos', 'project.json'), '{"schema":1}');
  usage(() => planSetup(repo, { url: binding.url, project: 'p' }, { env }), /add --join/);
  applySetup(planSetup(repo, { url: binding.url, project: 'p', join: true }, { env }), { env });
  assert.deepEqual([...store().index().keys()].sort(), [mine.id, theirs.id].sort());
  assert.match(store().partition.key, /^p--/);
});

test('--join needs a binding, and keeps the folder that has a damaged line', () => {
  usage(() => planSetup(repo, { join: true }, { env }), /linked to Kairos/);
  note('a');
  const { file } = store();
  appendFileSync(file, '{"id": damaged\n');
  link();
  applySetup(planSetup(repo, { join: true }, { env }), { env });
  assert.equal(store().index().size, 1);
  assert.ok(existsSync(file));
});

test('export and import keep ids, dates and curation, and importing twice adds nothing', async () => {
  const entry = note('a'), other = note('b');
  store().patch(entry.id, { validation_status: 'validated' });
  const file = join(home, 'copy.jsonl');
  assert.equal(exportFile(store(), file).entries, 2);
  usage(() => exportFile(store(), file), /already exists/);
  const origin = store().get(entry.id);
  repo = join(home, 'other'); mkdirSync(join(repo, '.git'), { recursive: true });
  assert.deepEqual(importFile(store(), file), { added: 2, already: 0 });
  assert.deepEqual(importFile(store(), file), { added: 0, already: 2 });
  const { version, ...copy } = store().get(entry.id), { version: _, ...before } = origin;
  assert.deepEqual(copy, before);
  assert.ok(store().get(other.id));

  const out = await run(['memory', 'export'], { cwd: repo, env });
  assert.equal(out.exit ?? 0, 0);
});

test('what was already sent stays sent only in the same project', () => {
  link();
  const entry = note('a');
  const sync = { state: 'synced', key: 'k', item_id: 'i', version: 1, event_id: 'e', hash: entry.hash, validation: 'observed' };
  store().patch(entry.id, { sync });
  const file = join(home, 'copy.jsonl');
  exportFile(store(), file);
  const into = () => { importFile(store(), file); return store().get(entry.id).sync; };
  env = { LOCALAPPDATA: join(home, 'local2'), XDG_STATE_HOME: join(home, 'state2') };
  assert.deepEqual(into(), sync);
  repo = join(home, 'unlinked'); mkdirSync(join(repo, '.git'), { recursive: true });
  assert.deepEqual(into(), { state: 'pending' });
});

test('a file that is not whole is refused before anything is added', () => {
  note('a'); note('b');
  const file = join(home, 'copy.jsonl'), bad = join(home, 'bad.jsonl');
  exportFile(store(), file);
  const lines = readFileSync(file, 'utf8').split('\n');
  repo = join(home, 'other'); mkdirSync(join(repo, '.git'), { recursive: true });
  for (const [text, pattern] of [['{}', /is not a file of/], ['', /is not a file of/], [lines.slice(0, 2).join('\n'), /incomplete/], [[lines[0], lines[1], '{"id"'].join('\n'), /damaged/],
    [[lines[0], lines[1], '{"id":"x"}'].join('\n'), /no valid id/]]) {
    writeFileSync(bad, text);
    usage(() => importFile(store(), bad), pattern);
  }
  usage(() => importFile(store(), join(home, 'missing')), /cannot read/);
  assert.equal(store().index().size, 0);
});

test('the join keeps the dates of the queue, the files it does not know and the decisions on candidates', () => {
  const text = 'Decidimos usar siempre consultas preparadas para la base de datos del proyecto.';
  session('c1', text); session('c2', text);
  const [candidate] = allCandidates(store()).items ?? allCandidates(store());
  ackCandidate(store(), { fingerprint: candidate.fingerprint, decision: 'rejected' });
  const dirs = journalDirs(repo, env), old = new Date(Date.now() - 10 * 86400000);
  for (const [folder, name] of [['prompts', 's9.log'], ['queue/processing', 'e2.json.claiming'], ['queue', 'extra.txt'], ['queue', '.tmp-1']]) {
    mkdirSync(join(dirs.base, folder), { recursive: true });
    writeFileSync(join(dirs.base, folder, name), '{"id":"aa"}\n');
    utimesSync(join(dirs.base, folder, name), old, old);
  }
  link();
  applySetup(planSetup(repo, { join: true }, { env }), { env });
  const linked = journalDirs(repo, env);
  assert.ok(Math.abs(statSync(join(linked.prompts, 's9.log')).mtimeMs - old.getTime()) < 2000);
  assert.ok(existsSync(join(linked.queue, 'processing', 'e2.json.claiming')));
  assert.ok(existsSync(join(dirs.queue, 'extra.txt')), 'what is not known is not deleted');
  assert.equal(existsSync(join(dirs.prompts, 's9.log')), false);
  assert.match(readFileSync(join(store().dir, 'candidates-ack.json'), 'utf8'), /rejected/);
});

test('--join is seen also when the address is written in another way, and links before it moves', () => {
  note('a');
  link();
  const plan = planSetup(repo, { url: 'https://K.example.com/', project: 'p', join: true }, { env });
  assert.ok(plan.changes.some(change => change.action === 'join'));
  assert.deepEqual(applySetup(plan, { env }).joined, { added: 1, already: 0 });
});

test('an import never brings back what was deleted in Kairos, nor sends what the file says', () => {
  link();
  const gone = note('gone'), cut = note('cut'), archived = note('archived'), before = session('s1', 'Decidimos A.');
  store().patch(archived.id, { sync: { state: 'synced', key: 'k3', item_id: 'i3', version: 1, remote_archived: true } });
  store().patch(gone.id, { sync: { state: 'synced', key: 'k', item_id: 'i', version: 1, remote_deleted: true } });
  store().patch(cut.id, { sync: { state: 'uncertain', key: 'k2', item_id: 'i2', event: { payload: { content: 'password=Sup3rSecret99' } } } });
  const file = join(home, 'copy.jsonl');
  exportFile(store(), file);
  // A second part of the same session, as a join leaves it.
  const lines = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const part = { ...lines.find(item => item.id === before.id), id: before.id.replace(/.$/, last => last === 'A' ? 'B' : 'A') };
  part.source = { ...part.source, id: `${part.source.id}:${part.id}` };
  writeFileSync(file, [{ ...lines[0], entries: lines.length }, ...lines.slice(1), part].map(item => JSON.stringify(item)).join('\n') + '\n');
  env = { LOCALAPPDATA: join(home, 'local2'), XDG_STATE_HOME: join(home, 'state2') };
  importFile(store(), file);
  assert.equal(store().get(gone.id).sync.remote_deleted, true);  // the same project: still marked
  assert.equal(store().get(archived.id).sync.remote_archived, true);
  assert.deepEqual(store().get(cut.id).sync, { state: 'pending', unsure: true, key: 'k2' });
  repo = join(home, 'unlinked'); mkdirSync(join(repo, '.git'), { recursive: true });
  assert.deepEqual(importFile(store(), file), { added: 4, already: 0, deleted_in_kairos: 1 });
  const item = id => eventOf(store().get(id), { projectId: 'q', version: 1 }).event.item_id;
  assert.notEqual(item(before.id), item(part.id));
});

test('an entry that is not valid is named, and one that grew when it was redacted comes in', () => {
  const entry = note('a');
  const file = join(home, 'copy.jsonl');
  exportFile(store(), file);
  const [head, line] = readFileSync(file, 'utf8').trim().split('\n');
  const write = change => writeFileSync(file, `${head}\n${JSON.stringify({ ...JSON.parse(line), ...change })}\n`);
  repo = join(home, 'other'); mkdirSync(join(repo, '.git'), { recursive: true });
  write({ title: '' });
  usage(() => importFile(store(), file), new RegExp(entry.id));
  write({ body: 'x'.repeat(70000) });
  assert.equal(importFile(store(), file).added, 1);
});

test('--join refuses a binding that is not complete or not valid, and moves nothing', () => {
  const mine = note('mine');
  mkdirSync(join(repo, '.kairos'), { recursive: true });
  for (const data of [{ url: binding.url }, { url: binding.url, project_id: 'BAD ID' }, { url: binding.url, project_id: '../../../OUTSIDE' }, { url: 'nonsense', project_id: 'p' }, { project_id: 'p' }, { url: 7, project_id: 7 }]) {
    writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, ...data }));
    usage(() => planSetup(repo, { join: true }, { env }), /--url and --project/);
  }
  assert.ok(existsSync(localPartitionDir(repo, env)));
  writeFileSync(join(repo, '.kairos', 'project.json'), '{"schema":1}');
  assert.ok(store().get(mine.id));
});

test('--join while changing the project moves the old one and joins the local memory too', () => {
  const mine = note('mine');
  link(); const old = note('old');
  const applied = applySetup(planSetup(repo, { url: binding.url, project: 'q', join: true }, { env }), { env });
  assert.deepEqual(applied.changes.map(change => change.action), ['update', 'move', 'join']);
  assert.deepEqual([...store().index().keys()].sort(), [mine.id, old.id].sort());
  assert.equal(existsSync(localPartitionDir(repo, env)), false);
});

test('a change of project whose queue already exists does not suggest --join', () => {
  link(); note('old');
  mkdirSync(journalDirs(repo, env).queue, { recursive: true });
  const theirs = journalDirs(repo, env).base.replace('p--', 'q--');
  mkdirSync(theirs, { recursive: true });
  usage(() => planSetup(repo, { url: binding.url, project: 'q', join: true }, { env }), /yours stays in p--/);
});

test('after a join with a damaged line, joining again does not bring back what was forgotten', () => {
  const mine = note('mine'), other = note('other');
  appendFileSync(store().file, '{"id":"km_broken\n');
  const local = store().file;
  link();
  applySetup(planSetup(repo, { join: true }, { env }), { env });
  assert.match(readFileSync(local, 'utf8'), /km_broken/);
  store().forget(mine.id);
  assert.equal(applySetup(planSetup(repo, { join: true }, { env }), { env }).status, 'unchanged');
  assert.deepEqual([...store().index().keys()], [other.id]);
});

test('a title that redaction made too long in an earlier version does not stop an import', () => {
  note('a');
  const file = join(home, 'copy.jsonl');
  exportFile(store(), file);
  const [head, line] = readFileSync(file, 'utf8').trim().split('\n');
  writeFileSync(file, `${head}\n${JSON.stringify({ ...JSON.parse(line), title: 'x'.repeat(404) })}\n`);
  repo = join(home, 'other'); mkdirSync(join(repo, '.git'), { recursive: true });
  assert.equal(importFile(store(), file).added, 1);
});

test('a search skips an entry that another process forgets meanwhile', () => {
  const gone = note('gone'), kept = note('kept');
  const reading = store(), list = reading.list.bind(reading);
  reading.list = options => { const records = list(options); store().forget(gone.id); return records; };
  assert.deepEqual(searchLocal(reading, validateQuery({ query: 'texto' })).items.map(item => item.id), [kept.id]);
});
