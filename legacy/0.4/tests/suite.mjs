import { readdirSync } from 'node:fs';

// Keep the release and no-spawn runners aligned with every client test file.
export const suite = readdirSync(new URL('./', import.meta.url))
  .filter(name => name.endsWith('.test.mjs')).sort().map(name => 'tests/' + name);
if (!suite.length) throw Error('empty_client_test_suite');
