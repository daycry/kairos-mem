// Where the journal keeps its working files: under the private state directory, one folder per
// store partition, never in the repository (port-journal-design.md, section 2).
import { join } from 'node:path';
import { stateHome } from '../paths.mjs';
import { partitionFor } from '../store.mjs';

export function journalDirs(root, env = process.env) {
  const { key } = partitionFor(root, env);
  const base = join(stateHome(env), 'journal', key);
  return { base, prompts: join(base, 'prompts'), pending: join(base, 'pending'), queue: join(base, 'queue') };
}
