// Exercise the installed CLI interface against an isolated integration server.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openStore } from '../lib/store.mjs';

const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const project = process.env.KAIROS_MEM_PROJECT || 'kairos-ci';
const resource = process.env.KAIROS_MEM_RESOURCE;
const marker = 'lifecycle' + randomUUID().replaceAll('-', '');
const bodyMarker = 'body' + randomUUID().replaceAll('-', '');
const secret = 'Sup3rS3cr3t0!!x';
const privateText = 'private-lifecycle-text';
const cwd = mkdtempSync(join(tmpdir(), 'kairos-live-'));
let step = 'git init';
const ok = () => console.log('ok ' + step);
function check(condition) {
  if (!condition) throw Error('Unexpected result');
}
function cli(args, input) {
  const output = execFileSync(process.execPath, [bin, ...args, '--json'], {
    cwd, input: JSON.stringify(input) ?? '', encoding: 'utf8', stdio: 'pipe', timeout: 30000,
  });
  const result = JSON.parse(output);
  check(!result.isError);
  return result;
}

// Kairos can return a JSON text block or a structured MCP result.
function toolData(result, field) {
  const data = result.structuredContent;
  if (Array.isArray(data?.[field])) return data[field];
  const text = result.content?.find(block => block.type === 'text')?.text ?? data?.result;
  return JSON.parse(text)[field];
}

// Accepted events may not have reached the read model yet.
async function eventually(predicate) {
  for (let i = 0; i < 30; i++) {
    if (predicate()) return;
    await sleep(1000);
  }
  throw Error('Timed out');
}

try {
  execFileSync('git', ['init', '--quiet'], { cwd, stdio: 'pipe' });
  ok();
  step = 'setup';
  check(process.env.KAIROS_MEM_TOKEN && /^http:\/\/127\.0\.0\.1:\d+$/.test(resource));
  cli(['setup', '--yes', '--url', resource, '--project', project]);
  ok();
  step = 'status --online';
  const status = cli(['status', '--online']);
  check(status.logged_in && status.project_id === project && status.resource === resource &&
    ['read', 'write'].every(permission => status.permissions.includes(permission)));
  ok();
  step = 'memory save';
  const saved = cli(['memory', 'save'], { kind: 'note', title: marker, source: { plugin: 'kairos-mem', id: marker },
    body: bodyMarker + ' password=' + secret + ' <private>' + privateText + '</private>' });
  check(saved.created && saved.id);
  ok();
  step = 'sync upload';
  const upload = cli(['sync']);
  check(upload.sent === 1 && !upload.stopped);
  const item = openStore(cwd).get(saved.id).sync.item_id;
  check(item);
  ok();
  async function state(expected) {
    step = 'get_observations ' + expected;
    await eventually(() => {
      const result = cli(['call', 'get_observations'], {
        project_id: project, ids: [item], include_state: true, include_content: false,
      });
      return toolData(result, 'states').some(row => row.id === item && row.state === expected);
    });
    ok();
  }
  await state('live');
  step = 'search';
  await eventually(() => {
    const result = cli(['call', 'search'], { project_ids: [project], q: marker });
    const text = JSON.stringify(result);
    check(!text.includes(secret) && !text.includes(privateText));
    const hit = toolData(result, 'items').find(row => row.item_id === item && row.project_id === project);
    if (!hit) return false;
    if ([hit.content, hit.excerpt].some(value => typeof value === 'string' && value.includes(bodyMarker))) return true;
    const observations = cli(['call', 'get_observations'], {
      project_id: project, ids: [item], include_content: true,
    });
    const content = toolData(observations, 'items').find(row => row.id === item)?.content;
    check(typeof content === 'string' && content.includes(bodyMarker));
    check(!content.includes(secret) && !content.includes(privateText));
    return true;
  });
  ok();
  step = 'memory forget';
  check(cli(['memory', 'forget', saved.id, '--confirm']).forgotten);
  ok();
  step = 'sync delete';
  const deletion = cli(['sync']);
  check(deletion.deleted === 1 && !deletion.stopped);
  ok();
  await state('deleted');
} catch {
  // Child errors can contain credentials and unredacted input.
  console.error('Failed: ' + step);
  process.exitCode = 1;
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
