// The plugin manifests of the three runtimes and the vendored Kairos files: valid JSON, one
// version everywhere, paths that exist, and vendored bytes that match SOURCE.json
// (plan-extraccion.md, section 7, jobs plugin-manifests and vendor).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = new URL('../', import.meta.url);
const path = name => fileURLToPath(new URL(name, ROOT));
const json = name => JSON.parse(readFileSync(new URL(name, ROOT), 'utf8'));
const PACKAGE = json('package.json');

test('every manifest carries the version of package.json', () => {
  const versions = {
    '.claude-plugin/plugin.json': json('.claude-plugin/plugin.json').version,
    '.claude-plugin/marketplace.json': json('.claude-plugin/marketplace.json').plugins[0].version,
    '.claude-plugin/marketplace.json metadata': json('.claude-plugin/marketplace.json').metadata.version,
    '.codex-plugin/plugin.json': json('.codex-plugin/plugin.json').version,
    '.agents/plugins/marketplace.json': json('.agents/plugins/marketplace.json').plugins[0].version,
  };
  for (const [where, version] of Object.entries(versions)) assert.equal(version, PACKAGE.version, where);
  assert.match(PACKAGE.version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
});

test('the marketplaces list exactly kairos-mem from this repository', () => {
  const claude = json('.claude-plugin/marketplace.json'), codex = json('.agents/plugins/marketplace.json');
  assert.deepEqual(claude.plugins.map(item => [item.name, item.source]), [['kairos-mem', './']]);
  assert.deepEqual(codex.plugins.map(item => [item.name, item.source]), [['kairos-mem', { source: 'local', path: './' }]]);
  for (const name of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json']) assert.equal(json(name).name, 'kairos-mem', name);
});

test('the paths the manifests declare exist', () => {
  const codex = json('.codex-plugin/plugin.json');
  for (const item of [...codex.skills, codex.hooks]) assert.ok(existsSync(path(item)), item);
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

test('the hooks of both runtimes call kairos-mem hook for the same events', () => {
  const events = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PreCompact', 'Stop', 'SessionEnd'];
  for (const [file, runtime] of [['hooks/hooks.json', 'claude'], ['hooks/codex-hooks.json', 'codex']]) {
    const { hooks } = json(file);
    assert.deepEqual(Object.keys(hooks), events, file);
    for (const [event, entries] of Object.entries(hooks)) {
      for (const entry of entries) for (const hook of entry.hooks) {
        assert.equal(hook.command, `node "\${CLAUDE_PLUGIN_ROOT}/bin/kairos-mem.mjs" hook --runtime ${runtime} --event ${event}`);
        assert.ok(hook.timeout > 0 && hook.timeout <= 10, `${file} ${event} timeout`);
      }
    }
  }
});

test('the vendored Kairos files match SOURCE.json', () => {
  const source = json('vendor/kairos/SOURCE.json');
  const listed = Object.keys(source.files).sort();
  const present = readdirSync(new URL('vendor/kairos/', ROOT), { recursive: true, withFileTypes: true }).filter(item => item.isFile())
    .map(item => join(item.parentPath ?? item.path, item.name).slice(fileURLToPath(new URL('vendor/kairos/', ROOT)).length).replaceAll('\\', '/'))
    .filter(name => name !== 'SOURCE.json').sort();
  assert.deepEqual(present, listed);
  for (const [name, { sha256, commit }] of Object.entries(source.files)) {
    assert.match(commit, /^[0-9a-f]{40}$/, `${name}: commit`);
    const digest = createHash('sha256').update(readFileSync(new URL(`vendor/kairos/${name}`, ROOT))).digest('hex');
    assert.equal(digest, sha256, name);
  }
});

test('T33 S3m only the tag push gets Git credentials', () => {
  const workflow = readFileSync(path('.github/workflows/release.yml'), 'utf8');
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(workflow.split('Tag the release')[0], /github.token/);
  assert.match(workflow, /github.token[\s\S]*git -c http.extraheader=.* push origin/);
});
