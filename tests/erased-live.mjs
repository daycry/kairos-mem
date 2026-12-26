// An event of kairos-mem whose text an administrator erased for good in the real Kairos (`admin erase-text`).
// scripts/kairos-it-stack.mjs erases it between `send` and `check`.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openStore } from '../lib/store.mjs';

const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const project = process.env.KAIROS_MEM_PROJECT || 'kairos-ci';
const resource = process.env.KAIROS_MEM_RESOURCE;
const [phase, home] = process.argv.slice(2);
const cwd = join(home, 'project'), before = join(home, 'before'), notes = join(home, 'sent.json');
let step = 'start', last = null;
const ok = () => console.log('ok ' + step);
function check(condition) {
  if (!condition) throw Error('Unexpected result');
}
function cli(args, input) {
  last = null;
  return last = JSON.parse(execFileSync(process.execPath, [bin, ...args, '--json'], {
    cwd, input: JSON.stringify(input) ?? '', encoding: 'utf8', stdio: 'pipe', timeout: 30000,
  }));
}
function stateOf(item) {
  const result = cli(['call', 'get_observations'], { project_id: project, ids: [item], include_state: true, include_content: true });
  const data = result.structuredContent;
  return { row: data?.states?.find(row => row.id === item), text: JSON.stringify(result) };
}
async function eventually(predicate) {
  for (let i = 0; i < 30; i++) {
    if (predicate()) return;
    await sleep(1000);
  }
  throw Error('Timed out');
}

async function send() {
  step = 'erased: upload';
  mkdirSync(cwd, { recursive: true });
  execFileSync('git', ['init', '--quiet'], { cwd, stdio: 'pipe' });
  cli(['setup', '--yes', '--url', resource, '--project', project]);
  const marker = 'erased' + randomUUID().replaceAll('-', '');
  const { id } = cli(['memory', 'save'], { kind: 'note', title: marker, body: 'text ' + marker, source: { plugin: 'kairos-mem', id: marker } });
  cpSync(openStore(cwd).dir, before, { recursive: true });  // as if the answer to the upload had never arrived
  const upload = cli(['sync']);
  check(upload.sent === 1 && !upload.stopped);
  const { item_id: item, event_id: event } = openStore(cwd).get(id).sync;
  check(item && event);
  await eventually(() => stateOf(item).row?.state === 'live');
  writeFileSync(notes, JSON.stringify({ id, item, marker }));
  ok();
  console.log('event ' + event);
}

async function verify() {
  const { id, item, marker } = JSON.parse(readFileSync(notes, 'utf8'));
  step = 'erased: include_state';
  const { row, text } = stateOf(item);
  check(row.erased === true && row.state === 'deleted' && !text.includes(marker));
  ok();

  step = 'erased: the same event again';
  const { dir } = openStore(cwd);
  rmSync(dir, { recursive: true, force: true });
  cpSync(before, dir, { recursive: true });
  const again = cli(['sync']);
  check(again.sent + again.duplicates === 1 && !again.rejected && !again.pending && !again.stopped);
  check(!stateOf(item).text.includes(marker));
  ok();
  step = 'erased: the queue does not insist';
  const quiet = cli(['sync']);
  check(!quiet.sent && !quiet.duplicates && !quiet.pending && !quiet.rejected && !quiet.stopped);
  ok();

  step = 'erased: a new version waits for the user';
  cli(['memory', 'correct', id, '--body', 'new text ' + marker]);
  const edited = cli(['sync']);
  check(!edited.sent && !edited.rejected && !edited.stopped && openStore(cwd).get(id).sync.conflict);
  ok();
  step = 'erased: a new version is refused';
  const forced = cli(['sync', '--resolve', id, 'keep-local']);
  check(!forced.sent && forced.rejected === 1 && forced.rejections[0].server_code === 'conflict' && !forced.stopped);
  const after = cli(['sync']);
  check(!after.sent && !after.rejected && !after.stopped);
  check(!stateOf(item).text.includes(marker));
  ok();
}

try {
  check(process.env.KAIROS_MEM_TOKEN && /^http:\/\/127\.0\.0\.1:\d+$/.test(resource));
  await ({ send, check: verify })[phase]();
} catch {
  // Child errors can contain credentials. The report of a sync holds counts and codes.
  const { sent, duplicates, rejected, pending, uncertain, rejections, stopped } = last ?? {};
  console.error('Failed: ' + step + ' ' + JSON.stringify({ sent, duplicates, rejected, pending, uncertain, codes: rejections?.map(item => item.server_code), stopped: stopped?.code }));
  process.exitCode = 1;
}
