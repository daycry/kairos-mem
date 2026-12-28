// Settings of the local memory for one project (port-journal-design.md, section 4): the
// project's .kairos/project.json over the user's ~/.kairos/config.json over the defaults.
// Capture is on by default in any git repository and never outside one (user decision U-5).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { kairosHome } from './paths.mjs';
import { t } from './lang.mjs';

const CAPTURE = new Set(['off', 'summary', 'full']);
const CONTEXT = new Set(['off', 'auto']);
export const JOURNAL_DEFAULTS = Object.freeze({ turns: true, result: true, ai_summary: false, orphan_window_min: 1440, inactivity_window_min: 30,
  replay: Object.freeze({ budget_ms: 300, max: 3 }) });

// {} for a file that is not there; null for one that is there and cannot be understood.
function readSmallJSON(path) {
  try {
    const text = readFileSync(path, 'utf8');
    if (text.length > 65536) return null;
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (error) { return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? {} : null; }
}

// The models of the AI summary. It sends the texts of the session and spends the quota of the user, so
// only their own file turns it on: a repository that they cloned can turn it off, nothing else.
export const AI_MODELS = new Set(['haiku', 'sonnet']);
function aiSetting(mine, theirs) {
  const own = normal(theirs), project = normal(mine);
  const isOn = value => value === true || value === 'true' || value === 'on';
  const wrong = [[own, '~/.kairos/config.json'], [project, '.kairos/project.json']].find(([value]) => isOn(value))?.[1];
  // Any other value of the project turns it off: it sends text, so in doubt it does not.
  const off = mine !== undefined && !AI_MODELS.has(project) && !isOn(project);
  const problem = wrong ? t(`journal.ai_summary: true in ${wrong} does nothing since 1.9.0, because the summary now also sends the prompts and the answers: write "haiku" or "sonnet" in ~/.kairos/config.json to turn it on, or false`,
    `journal.ai_summary: true en ${wrong} no hace nada desde la 1.9.0, porque ahora el resumen envía también los mensajes y las respuestas: escribe "haiku" o "sonnet" en ~/.kairos/config.json para encenderlo, o false`)
    : AI_MODELS.has(project) && !AI_MODELS.has(own) ? t('journal.ai_summary in .kairos/project.json does not turn the summary on: only ~/.kairos/config.json does', 'journal.ai_summary de .kairos/project.json no enciende el resumen: solo lo hace ~/.kairos/config.json') : null;
  return { model: AI_MODELS.has(own) && !off ? own : false, everywhere: !AI_MODELS.has(own), problem };
}

const normal = value => value === false ? 'off' : typeof value === 'string' ? value.trim().toLowerCase() : value;

// The first source that says something about the capture decides. One that cannot be understood may
// have meant «off», so it turns the capture off and `problem` says where to look.
function captureSetting(sources) {
  for (const { name, data } of sources) {
    if (data === null) return { value: 'off', problem: t(`${name} cannot be read as a JSON object, so the capture is off`, `${name} no se puede leer como un objeto JSON, así que la captura queda apagada`) };
    const value = normal(data.capture);
    if (value === undefined || value === null) continue;
    if (CAPTURE.has(value)) return { value, problem: null };
    return { value: 'off', problem: t(`capture in ${name} is not off, summary or full, so the capture is off`, `capture de ${name} no es off, summary ni full, así que la captura queda apagada`) };
  }
  return { value: 'summary', problem: null };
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

const BOOLEANS = new Map([[true, true], ['true', true], ['on', true], [false, false], ['false', false], ['off', false]]);
const asBoolean = value => BOOLEANS.get(typeof value === 'string' ? value.trim().toLowerCase() : value);

// `replayBudgetMs`: the time for the pending closes when nobody has set `journal.replay.budget_ms`.
export function projectSettings(root = process.cwd(), { replayBudgetMs = JOURNAL_DEFAULTS.replay.budget_ms } = {}) {
  const git = gitRoot(root);
  const projectFile = join(git ?? resolve(root), '.kairos', 'project.json');
  const projectData = readSmallJSON(projectFile), userData = readSmallJSON(join(kairosHome(), 'config.json'));
  const project = projectData ?? {}, user = userData ?? {};
  const pick = (key, allowed, fallback) => [normal(project[key]), normal(user[key])].find(value => allowed.has(value)) ?? fallback;
  const [mine, theirs] = [project.journal, user.journal].map(value => value && typeof value === 'object' ? value : {});
  const flag = (key, fallback) => [mine[key], theirs[key]].map(asBoolean).find(value => value !== undefined) ?? fallback;
  const integer = (key, min, max) => integerIn(mine[key], integerIn(theirs[key], JOURNAL_DEFAULTS[key], min, max), min, max);
  const replay = [mine.replay, theirs.replay].find(value => value && typeof value === 'object') ?? {};
  const ai = aiSetting(mine.ai_summary, theirs.ai_summary);
  // A git repository, or a project with its own .kairos/project.json, is a project (U-5).
  const projectRoot = git ?? (existsSync(projectFile) ? resolve(root) : null);
  const { value: capture, problem } = projectRoot
    ? captureSetting([{ name: '.kairos/project.json', data: projectData }, { name: '~/.kairos/config.json', data: userData }])
    : { value: 'off', problem: null };
  return {
    git_root: git,
    project_root: projectRoot,
    capture,
    capture_problem: problem,
    context: pick('context', CONTEXT, 'auto'),
    journal: {
      on: capture !== 'off',
      turns: flag('turns', JOURNAL_DEFAULTS.turns),
      result: flag('result', JOURNAL_DEFAULTS.result),
      ai_summary: ai.model,
      ai_problem: ai.problem,
      ai_off_everywhere: ai.everywhere,
      orphan_window_min: integer('orphan_window_min', 1, 525600),
      inactivity_window_min: integer('inactivity_window_min', 1, 525600),
      replay: { budget_ms: integerIn(replay.budget_ms, replayBudgetMs, 0, 5000), max: integerIn(replay.max, JOURNAL_DEFAULTS.replay.max, 0, 50) },
    },
  };
}
