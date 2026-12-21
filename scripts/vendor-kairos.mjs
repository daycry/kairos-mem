import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkVendor(dir = fileURLToPath(new URL('../vendor/kairos/', import.meta.url))) {
  const { files } = JSON.parse(readFileSync(join(dir, 'SOURCE.json'), 'utf8'));
  const present = readdirSync(dir, { recursive: true })
    .filter(name => name !== 'SOURCE.json' && !statSync(join(dir, name)).isDirectory())
    .map(name => name.replaceAll('\\', '/')).sort();
  assert.deepEqual(present, Object.keys(files).sort());
  for (const [name, { sha256, commit }] of Object.entries(files)) {
    assert.match(commit, /^[0-9a-f]{40}$/, `${name}: commit`);
    const digest = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
    assert.equal(digest, sha256, name);
  }
  return present.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--check') throw new Error('Usage: node scripts/vendor-kairos.mjs --check');
  console.log(`Verified ${checkVendor()} vendored files`);
}
