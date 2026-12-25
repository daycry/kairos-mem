// Where the journal keeps its working files: under the private state directory, one folder per
// store partition, never in the repository (port-journal-design.md, section 2).
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stateHome } from '../paths.mjs';
import { gitRoot } from '../settings.mjs';
import { localKey, partitionFor } from '../store.mjs';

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
  return { base, prompts: join(base, 'prompts'), pending: join(base, 'pending'), queue: join(base, 'queue'),
    texts: join(base, 'texts'), privates: join(base, 'private') };
}

// The folder of the repository itself, which all its worktrees share.
export function commonDir(base) {
  try {
    const dot = join(base, '.git');
    let dir = dot;
    if (!statSync(dot).isDirectory()) {
      dir = resolve(base, /^gitdir: (.+)$/m.exec(readFileSync(dot, 'utf8'))[1].trim());
      try { dir = resolve(dir, readFileSync(join(dir, 'commondir'), 'utf8').trim()); } catch { /* a submodule has none */ }
    }
    return realpathSync.native(dir);
  } catch { return null; }
}

// The working tree of a session that closed in `cwd`, if it is of the project of `root`: the same
// repository, another of its worktrees or another clone with the same binding. Null when that folder
// is gone or belongs to something else, whose files and commits are not of this project.
export function sessionTree(cwd, root, env = process.env) {
  const base = gitRoot(root) ?? resolve(root);
  let tree;
  // A folder can be a link: the path as written says which project it is, as when it was captured.
  try { tree = cwd && statSync(cwd).isDirectory() ? gitRoot(cwd) : null; } catch { return null; }
  if (!tree) return null;
  if (localKey(tree) === localKey(base)) return base;
  try { if (partitionFor(tree, env).key === partitionFor(base, env).key) return tree; } catch { return null; }
  const shared = commonDir(tree);
  return shared && shared === commonDir(base) ? tree : null;
}

export const SESSION_PLUGIN = 'kairos-mem';
export const sessionSource = sessionId => ({ plugin: SESSION_PLUGIN, id: `session/${sessionId}` });
