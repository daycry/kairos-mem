// Where the journal keeps its working files: under the private state directory, one folder per
// store partition, never in the repository (port-journal-design.md, section 2).
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { stateHome } from '../paths.mjs';
import { partitionFor } from '../store.mjs';

// A folder of the journal must be a real directory: never a symbolic link or a junction (which
// lstat reports as a link on Windows), so nothing outside the private state is listed, moved or
// deleted. Absent counts as safe; `create` makes it first.
export function isRealDir(path, { create = false } = {}) {
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
  try { const info = lstatSync(path); return info.isDirectory() && !info.isSymbolicLink(); }
  catch (error) { return error.code === 'ENOENT'; }
}

export function journalDirs(root, env = process.env) {
  const { key } = partitionFor(root, env);
  const base = join(stateHome(env), 'journal', key);
  return { base, prompts: join(base, 'prompts'), pending: join(base, 'pending'), queue: join(base, 'queue') };
}

export const SESSION_PLUGIN = 'kairos-mem';
export const sessionSource = sessionId => ({ plugin: SESSION_PLUGIN, id: `session/${sessionId}` });
