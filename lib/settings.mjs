// Settings of the local memory for one project (port-journal-design.md, section 4): the
// project's .kairos/project.json over the user's ~/.kairos/config.json over the defaults.
// Capture is on by default in any git repository and never outside one (user decision U-5).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { kairosHome } from './paths.mjs';

const CAPTURE = new Set(['off', 'summary', 'full']);
const CONTEXT = new Set(['off', 'auto']);
export const JOURNAL_DEFAULTS = Object.freeze({ turns: true, ai_summary: false, orphan_window_min: 1440, inactivity_window_min: 30,
  replay: Object.freeze({ budget_ms: 300, max: 3 }) });

function readSmallJSON(path) {
  try {
    const text = readFileSync(path, 'utf8');
    if (text.length > 65536) return {};
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

export function gitRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

const integerIn = (value, fallback, min, max) => {
  const number = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
  return Number.isInteger(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

export function projectSettings(root = process.cwd()) {
  const git = gitRoot(root);
  const projectFile = join(git ?? resolve(root), '.kairos', 'project.json');
  const project = readSmallJSON(projectFile);
  const user = readSmallJSON(join(kairosHome(), 'config.json'));
  const pick = (key, allowed, fallback) => allowed.has(project[key]) ? project[key] : allowed.has(user[key]) ? user[key] : fallback;
  const journal = { ...(user.journal && typeof user.journal === 'object' ? user.journal : {}),
    ...(project.journal && typeof project.journal === 'object' ? project.journal : {}) };
  const replay = journal.replay && typeof journal.replay === 'object' ? journal.replay : {};
  // A git repository, or a project with its own .kairos/project.json, is a project (U-5).
  const projectRoot = git ?? (existsSync(projectFile) ? resolve(root) : null);
  const capture = projectRoot ? pick('capture', CAPTURE, 'summary') : 'off';
  return {
    git_root: git,
    project_root: projectRoot,
    capture,
    context: pick('context', CONTEXT, 'auto'),
    journal: {
      on: capture !== 'off',
      turns: journal.turns !== false,
      ai_summary: journal.ai_summary === true,
      orphan_window_min: integerIn(journal.orphan_window_min, JOURNAL_DEFAULTS.orphan_window_min, 1, 525600),
      inactivity_window_min: integerIn(journal.inactivity_window_min, JOURNAL_DEFAULTS.inactivity_window_min, 1, 525600),
      replay: { budget_ms: integerIn(replay.budget_ms, JOURNAL_DEFAULTS.replay.budget_ms, 0, 5000), max: integerIn(replay.max, JOURNAL_DEFAULTS.replay.max, 0, 50) },
    },
  };
}
