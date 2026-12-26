// The plugin manifests of the four runtimes and the vendored Kairos files: valid JSON, one
// version everywhere, paths that exist, and vendored bytes that match SOURCE.json
// (plan-extraccion.md, section 7, jobs plugin-manifests and vendor).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkVendor } from '../scripts/vendor-kairos.mjs';
import { checkContents } from '../scripts/release-check.mjs';
import { releaseNotes } from '../scripts/release-notes.mjs';
import { CURSOR_EVENTS, CURSOR_TIMEOUTS } from '../lib/register.mjs';
import { tmpdir } from 'node:os';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = new URL('../', import.meta.url);
const path = name => fileURLToPath(new URL(name, ROOT));
const json = name => JSON.parse(readFileSync(new URL(name, ROOT), 'utf8'));
const PACKAGE = json('package.json');

test('kairos-it always logs out of GHCR as its final step', () => {
  const workflow = readFileSync(path('.github/workflows/ci.yml'), 'utf8');
  const job = workflow.split('  kairos-it:\n')[1].split('  release-check:')[0];
  assert.match(job, /run: node scripts\/kairos-it-stack\.mjs\s+- name: [^\n]+\s+if: always\(\)\s+run: docker logout ghcr\.io\s*$/);
});

test('npm and release-check exclude integration artifacts and keep runtime maps', () => {
  assert.ok(PACKAGE.files.includes('vendor/'));
  assert.ok(PACKAGE.files.includes('!vendor/kairos/kairos-it.*'));
  const job = readFileSync(path('.github/workflows/ci.yml'), 'utf8').split('  release-check:')[1];
  assert.match(job, /run: npm run release:check/);
  assert.equal(PACKAGE.scripts['release:check'], 'node scripts/release-check.mjs');
  const files = [PACKAGE.bin['kairos-mem'], 'contracts/cli/v1/exit-codes.json',
    'vendor/kairos/mcp-tool-permissions.json', 'vendor/kairos/mcp-write-tools.json',
    'index.mjs', 'opencode/kairos-mem.mjs', 'opencode/text.mjs', 'lib/privacy.mjs'].map(name => 'package/' + name);
  checkContents(files);
  for (const missing of files) assert.throws(() => checkContents(files.filter(file => file !== missing)), /Missing/);
  for (const leak of ['vendor/kairos/kairos-it.py', 'vendor/kairos/kairos-it.json', 'docs/a', 'tests/a', '.github/a']) {
    assert.throws(() => checkContents([...files, 'package/' + leak]), assert.AssertionError);
  }
});

test('every manifest carries the version of package.json', () => {
  const versions = {
    '.claude-plugin/plugin.json': json('.claude-plugin/plugin.json').version,
    '.claude-plugin/marketplace.json': json('.claude-plugin/marketplace.json').plugins[0].version,
    '.claude-plugin/marketplace.json metadata': json('.claude-plugin/marketplace.json').metadata.version,
    '.codex-plugin/plugin.json': json('.codex-plugin/plugin.json').version,
    '.cursor-plugin/plugin.json': json('.cursor-plugin/plugin.json').version,
    '.agents/plugins/marketplace.json': json('.agents/plugins/marketplace.json').plugins[0].version,
  };
  for (const [where, version] of Object.entries(versions)) assert.equal(version, PACKAGE.version, where);
  assert.match(PACKAGE.version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
});

test('the marketplaces list exactly kairos-mem from this repository', () => {
  const claude = json('.claude-plugin/marketplace.json'), codex = json('.agents/plugins/marketplace.json');
  assert.deepEqual(claude.plugins.map(item => [item.name, item.source]), [['kairos-mem', './']]);
  assert.deepEqual(codex.plugins.map(item => [item.name, item.source]), [['kairos-mem', { source: 'local', path: './' }]]);
  for (const name of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json']) assert.equal(json(name).name, 'kairos-mem', name);
});

test('the paths the manifests declare exist', () => {
  const codex = json('.codex-plugin/plugin.json');
  const cursor = json('.cursor-plugin/plugin.json');
  for (const item of [...codex.skills, codex.hooks, cursor.skills, cursor.hooks]) assert.ok(existsSync(path(item)), item);
  assert.ok(existsSync(path(PACKAGE.bin['kairos-mem'])));
  for (const target of Object.values(PACKAGE.exports)) assert.ok(existsSync(path(target)), target);
});

test('every skill has a SKILL.md with name and description', () => {
  for (const name of readdirSync(new URL('skills/', ROOT))) {
    const text = readFileSync(new URL(`skills/${name}/SKILL.md`, ROOT), 'utf8');
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(front, `${name}: front matter`);
    assert.match(front[1], new RegExp(`^name: ${name}$`, 'm'));
    assert.match(front[1], /^description: .{40,}$/m);
  }
});

test('the hooks of Claude Code and Codex call kairos-mem hook for the same events', () => {
  // Only events with work to do: each one starts a process, PostToolUse on every tool call.
  const events = ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd'];
  for (const [file, runtime] of [['hooks/hooks.json', 'claude'], ['hooks/codex-hooks.json', 'codex']]) {
    const { hooks } = json(file);
    assert.deepEqual(Object.keys(hooks), events, file);
    for (const [event, entries] of Object.entries(hooks)) {
      for (const entry of entries) for (const hook of entry.hooks) {
        assert.equal(hook.command, `node "\${CLAUDE_PLUGIN_ROOT}/bin/kairos-mem.mjs" hook --runtime ${runtime} --event ${event}`);
        assert.ok(hook.timeout > 0 && hook.timeout <= 30, `${file} ${event} timeout`);
        // Claude Code goes on without waiting for what is only kept.
        assert.equal(hook.async, runtime === 'claude' && ['UserPromptSubmit', 'Stop'].includes(event) ? true : undefined);
      }
    }
  }
});

test('Cursor gets the same events under its own names, with a path every shell understands', () => {
  const { version, hooks } = json('hooks/cursor-hooks.json');
  assert.equal(version, 1);
  assert.deepEqual(Object.keys(hooks), Object.keys(CURSOR_EVENTS));
  for (const [name, entries] of Object.entries(hooks)) {
    assert.deepEqual(entries.map(hook => hook.command), [`node ./bin/kairos-mem.mjs hook --runtime cursor --event ${CURSOR_EVENTS[name]}`]);
    assert.equal(entries[0].timeout, CURSOR_TIMEOUTS[CURSOR_EVENTS[name]]);
  }
});

test('the vendored Kairos files match SOURCE.json', () => {
  assert.equal(PACKAGE.scripts['vendor:check'], 'node scripts/vendor-kairos.mjs --check');
  checkVendor();
});

test('vendor check rejects unregistered files and changed bytes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-vendor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(path('vendor/kairos'), dir, { recursive: true });
  checkVendor(dir);
  const extra = join(dir, 'unlisted.json');
  writeFileSync(extra, '{}');
  assert.throws(() => checkVendor(dir), /unlisted\.json/);
  rmSync(extra);
  writeFileSync(join(dir, 'mcp-write-tools.json'), '{}');
  assert.throws(() => checkVendor(dir), /mcp-write-tools\.json/);
});

test('T33 S3m only the last steps of a release get credentials, and it never touches npm', () => {
  const workflow = readFileSync(path('.github/workflows/release.yml'), 'utf8');
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(workflow.split('Tag the release')[0], /github.token/);
  assert.match(workflow, /github.token[\s\S]*git -c http.extraheader=.* push origin/);
  assert.doesNotMatch(workflow, /NPM_TOKEN|npm publish|id-token/);
});

test('npm gets the file of the GitHub release, checked before the token is available', () => {
  const workflow = readFileSync(path('.github/workflows/npm-publish.yml'), 'utf8');
  const [before, publish] = workflow.split('- name: Publish to npm');
  assert.match(before, /ref: refs\/tags\/kairos-mem--v/);
  assert.match(before, /sha256sum --check --strict SHA256SUMS/);
  assert.match(before, /diff -r a b/);
  assert.doesNotMatch(before, /secrets\.NPM_TOKEN/);
  assert.match(publish, /npm publish "\.\/released\/daycry-kairos-mem-/);
  assert.doesNotMatch(workflow, /contents: write/);
});

test('the release notes are the section of that version, and a missing one stops the release', () => {
  const changelog = '# Historial\n\n## 1.1.0\n\n- Nuevo\n\n## 1.0.0\n\n- Viejo\n';
  const notes = releaseNotes('1.1.0', changelog);
  assert.match(notes, /^- Nuevo\n/);
  assert.equal(notes.includes('Viejo'), false);
  assert.match(notes, /download\/kairos-mem--v1\.1\.0\/daycry-kairos-mem-1\.1\.0\.tgz/);
  assert.throws(() => releaseNotes('2.0.0', changelog), /no section/);
  assert.throws(() => releaseNotes('1.0.0', '## 1.0.0\n\n## 0.9.0\n- x'), /empty/);
  assert.match(releaseNotes(PACKAGE.version, readFileSync(path('CHANGELOG.md'), 'utf8')), /## Install/);
});

test('the installation addresses of the documentation are those of this version', () => {
  for (const name of ['README', 'docs/getting-started', 'docs/upgrade-from-0.4']) for (const file of [`${name}.md`, `${name}.es.md`]) {
    const found = [...readFileSync(path(file), 'utf8').matchAll(/kairos-mem--v([\d.]+)\/daycry-kairos-mem-([\d.]+)\.tgz/g)];
    assert.ok(found.length, file);
    for (const [, tag, version] of found) assert.deepEqual([tag, version], [PACKAGE.version, PACKAGE.version], file);
  }
});
