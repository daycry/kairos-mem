// What a CI job does with another plugin's approved documents, against an isolated integration server
// (scripts/kairos-it-stack.mjs): a CI token in the environment and `.kairos/project.json`, with no login and no setup.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
const { KAIROS_MEM_RESOURCE: resource, KAIROS_MEM_TOKEN: token, KAIROS_IT_READER: reader } = process.env;
const project = process.env.KAIROS_MEM_PROJECT || 'kairos-ci';
const cwd = mkdtempSync(join(tmpdir(), 'kairos-documents-'));
const env = { ...process.env, HOME: cwd, USERPROFILE: cwd };
const document_id = randomUUID();
let step = 'environment';
const ok = () => console.log('ok ' + step);
function check(condition, what) {
  if (!condition) throw Error(what);
}
function cli(args, input, key = token) {
  const output = execFileSync(process.execPath, [bin, ...args, '--json'], { cwd, env: { ...env, KAIROS_MEM_TOKEN: key }, input: input ? JSON.stringify(input) : '', encoding: 'utf8', stdio: 'pipe', timeout: 30000 });
  check(!output.includes(token) && !output.includes(reader), 'token shown');
  return JSON.parse(output);
}
const call = (tool, args) => cli(['call', tool, '--project', project], { project_id: project, ...args });
const data = result => {
  check(!result.isError, 'refused');
  return Number.isInteger(result.structuredContent?.version) ? result.structuredContent : JSON.parse(result.structuredContent?.result ?? result.content.find(block => block.type === 'text').text);
};
const publish = (version, content) => call('publish_document', { document: { document_id, version, title: 'A synthetic lesson', content, category: 'lesson', tags: ['test'],
  source: { uri: 'repo://docs/knowledge/approved/LES-001.md', sha256: createHash('sha256').update(content).digest('hex') },
  validation: { status: 'validated', evidence: ['documents-live'], validated_by: 'documents-live' } } });
const current = () => data(call('document_status', { document_id }));

try {
  check(token?.startsWith('mpo_') && reader?.startsWith('mpo_') && /^http:\/\/127\.0\.0\.1:\d+$/.test(resource), 'environment');
  mkdirSync(join(cwd, '.kairos'));
  writeFileSync(join(cwd, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: resource, project_id: project }));
  const status = cli(['status', '--online']);
  check(status.logged_in && status.kind === 'ci' && ['publish', 'validate'].every(permission => status.permissions.includes(permission)), 'permissions');
  ok();

  step = 'publish_document';
  check(data(publish(1, 'First text')).version === 1 && data(publish(1, 'First text')).version === 1, 'repeated');
  const first = current();
  check(first.version === 1 && !first.deleted && first.source_sha256 === createHash('sha256').update('First text').digest('hex'), 'status');
  ok();

  step = 'a new version, and one that conflicts';
  check(data(publish(2, 'Second text')).version === 2, 'version');
  check(publish(2, 'Other text').isError === true, 'conflict');
  check(current().version === 2, 'status');
  ok();

  step = 'revoke_document';
  check(data(call('revoke_document', { document_id, version: 3 })).version === 3, 'version');
  const last = current();
  check(last.version === 3 && last.deleted === true, 'status');
  ok();

  // The sync recognises its own upload by the date of the event (lib/memory/sync.mjs).
  step = 'an observation keeps the date of its event';
  const item_id = randomUUID(), occurred_at = '2026-01-02T03:04:05Z', none = randomUUID();
  check(!cli(['call', 'remember'], { event: { event_id: randomUUID(), item_id, version: 1, project_id: project, session_id: 'memory:documents-live', agent_id: 'documents-live',
    event_type: 'note', occurred_at, generate: false, payload: { title: 'A synthetic note', content: 'Synthetic text', validation_status: 'observed' } } }).isError, 'remember');
  const { states, items } = call('get_observations', { ids: [item_id, none], include_state: true, include_content: true }).structuredContent;
  check(states[0].state === 'live' && states[0].version === 1 && states[1].state === 'unknown', 'states');
  check(Date.parse(items.find(item => item.id === item_id).occurred_at) === Date.parse(occurred_at), 'date');
  ok();

  // Kairos takes nothing as validated without evidence of it.
  step = 'a validated entry goes up';
  execFileSync('git', ['init', '--quiet'], { cwd, stdio: 'pipe' });
  const { id } = cli(['memory', 'save'], { kind: 'decision', title: 'A synthetic decision', body: 'Synthetic text', source: { plugin: 'kairos-mem', id: randomUUID() } });
  cli(['memory', 'validate', id]);
  const upload = cli(['sync']);
  check(upload.sent === 1 && !upload.rejected && !upload.stopped, 'upload');
  ok();

  // A program decides with the code of Kairos, so `call` hands it over as it came.
  step = 'call keeps the code of a refusal';
  const code = result => result.isError === true && result._meta?.['kairos/code'];
  const event = { event_id: randomUUID(), item_id: randomUUID(), version: 1, session_id: 'memory:documents-live', agent_id: 'documents-live', event_type: 'note', occurred_at, generate: false,
    payload: { title: 'A synthetic note', content: 'Synthetic text', validation_status: 'observed' } };
  check(code(cli(['call', 'remember'], { event: { ...event, project_id: project, item_id, payload: { ...event.payload, content: 'Other text' } } })) === 'conflict', 'conflict');
  check(code(cli(['call', 'remember'], { event: { project_id: project } })) === 'invalid_request', 'invalid request');
  check(code(call('nothing_like_it', {})) === 'unknown_tool', 'unknown tool');
  check(code(cli(['call', 'remember'], { event: { ...event, project_id: project } }, reader)) === 'forbidden', 'forbidden');
  // A project out of reach looks like one that does not exist.
  const other = 'kairos-documents-other';
  writeFileSync(join(cwd, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: resource, project_id: other }));
  check(code(cli(['call', 'remember'], { event: { ...event, project_id: other } })) === 'not_found', 'not found');
  ok();
} catch (error) {
  // Errors of the processes can contain credentials: only the text of the checks is shown.
  console.error(`Failed: ${step} (${/^[a-z ]+$/.test(error.message) ? error.message : error.name}${Number.isInteger(error.status) ? ', exit ' + error.status : ''})`);
  process.exitCode = 1;
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
