#!/usr/bin/env node
// Manual measurement, not part of the package: how often an agent cites or opens a memory that it was
// given at the start of a session, read from the transcripts that Claude Code and Codex keep on this
// machine. It writes one JSON object whose values are ONLY numbers under fixed keys: never a text, a
// title, an id, a path or a project name. With --estimator it compares `characters / 4` with the
// tokens that the provider counts, on synthetic texts.
import { createReadStream, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const HELP = `Usage: node measure-usage.mjs [options]

Reads local transcripts and prints JSON with counts only.

  --claude DIR     transcripts of Claude Code (default: ~/.claude/projects)
  --codex DIR      transcripts of Codex (default: ~/.codex/sessions)
  --own A,B        folder names (or their beginning) that count as the repositories of the memory
                   itself (default: kairos)
  --temp DIR,DIR   folders whose sessions are synthetic (default: the temporary folder)
  --estimator      instead of the transcripts, compare characters / 4 with the count of the provider:
                   up to 20 calls to \`claude -p\` with the session that is already open
  --model NAME     model of --estimator (default: haiku)
  --check NAME     second model, on one text per language joined from all of them (3 calls)
  --help           this text
`;

// ---------------------------------------------------------------- what was injected

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const JOURNAL = /^(?:Journal de sesión \(|Session journal \()/;
const CURATED = /^(?:Memoria validada del proyecto \(|Validated project memory \()/;
const TECHNICAL = /^Memoria técnica del área activa/;
// Since 1.11 the line of a session has the same form, and both say what they cost to open.
const CURATED_LINE = /^- \[[^\]]+\] (.*) \((km_[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?: · ~\d+ tok)?\)$/;
const SESSION_FIELD = / · (?:sesión|session): (\S+)/;
const SOURCE_FIELD = / · (?:fuente|source): /;
const DOCUMENT_ID = /(?<![\w./\\:-])((?:[\w-]+\.)*(?:ADR|GOT|LES)-\d{3})(?![\w])/i;
const AI_MARK = /^(?:resumen de la IA, sin comprobar|AI summary, not checked): /;

const squash = text => String(text).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

// The memories of one injected text: { source, kind, id, titles }. kairos-mem and custom-agents share a
// heading; only custom-agents writes the source of each session entry, or the folder in the heading.
export function parseContext(text) {
  const out = [];
  let block = '', folder = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (JOURNAL.test(line)) { block = 'session'; folder = line.includes('docs/knowledge/journal'); continue; }
    if (CURATED.test(line)) { block = 'curated'; continue; }
    if (TECHNICAL.test(line)) { block = 'technical'; continue; }
    if (/^ {2}/.test(line) && block === 'session') continue;
    if (!line.startsWith('- ')) { block = ''; continue; }
    if (block === 'session' && /^- \d{4}-\d{2}-\d{2} · /.test(line)) {
      const theirs = folder || SOURCE_FIELD.test(line);
      const body = line.slice(15).split(theirs ? SOURCE_FIELD : SESSION_FIELD)[0];
      const rest = body.includes(' · ') ? body.slice(body.indexOf(' · ') + 3) : body;
      out.push({ source: theirs ? 'custom_agents' : 'kairos_mem', kind: 'session', id: line.match(SESSION_FIELD)?.[1] ?? '',
        titles: [body, rest].map(item => squash(item.replace(AI_MARK, ''))) });
    } else if (block === 'curated' || block === 'session') {
      const found = line.match(CURATED_LINE);
      if (found) out.push({ source: 'kairos_mem', kind: block, id: found[2], titles: [squash(found[1])] });
    } else if (block === 'technical') {
      // `[mark · ]ID · status · area · title · path`: the id is ADR-001 and the like, or the one of another backend.
      const parts = line.slice(2).split(' · ');
      const first = Math.max(0, parts.slice(0, 2).findIndex(part => /^[\w.-]*[\d-][\w.-]*$/.test(part)));
      const id = parts[first].match(/^[\w.-]*[\d-][\w.-]*$/)?.[0] ?? '';
      out.push({ source: 'custom_agents', kind: 'technical', id: id.toUpperCase(), titles: [squash(parts[first + 3] ?? line)] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the detector

const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Does an answer name this id? The whole id, or its beginning: the first group of a UUID or 10
// characters of a km_ id. Never inside a path or a longer word: the folder of a session has its UUID.
export function cites(text, id) {
  if (!id) return false;
  const uuid = new RegExp(`^${UUID}$`, 'i').test(id);
  const short = uuid ? id.slice(0, 8) : id.startsWith('km_') ? id.slice(0, 13) : id;
  const more = id.slice(short.length);
  let tail = '';
  for (const char of [...more].reverse()) tail = `(?:${escaped(char)}${tail})?`;
  // Short ids of documents are also written as ADR-001/ADR-002: there a bar is not a path.
  if (!uuid && !id.startsWith('km_')) return new RegExp(`(?<![\\w.\\\\-])(?<!(?<!\\d{3})/)${escaped(id)}(?![\\w\\\\-]|\\.\\w)`, 'i').test(text);
  // A path before (/ or \\) or after; a file name after (.jsonl).
  return new RegExp(`(?<![\\w/\\\\.-])${escaped(short)}${tail}(?:…|\\.{3})?(?![\\w/\\\\-]|\\.\\w)`, 'i').test(text);
}

const MIN_TITLE = 20;
export const citesTitle = (text, titles) => { const flat = squash(text); return titles.some(title => title.length >= MIN_TITLE && flat.includes(title)); };

// What one tool call does with the memory: ids that it opens, or a look at the index.
export function toolUse(name, input) {
  const text = typeof input === 'string' ? input : JSON.stringify(input ?? {});
  const command = typeof input === 'object' && typeof input?.command === 'string' ? input.command : text;
  const out = { opened: [], open: false, look: false, file: '' };
  if (/kairos/i.test(name)) {
    if (/(?:^|_|\.)(?:get_observations|details)$/.test(name)) { out.open = true; out.opened.push(...(text.match(/[\w-]{6,}/g) ?? [])); }
    if (/(?:^|_|\.)(?:search|context|timeline)$/.test(name)) out.look = true;
  }
  if (/^(?:Bash|PowerShell|shell|shell_command|exec|exec_command|local_shell)$/i.test(name)) {
    for (const found of command.matchAll(/kairos-mem(?:\.mjs)?(?:\\?["'])?\s+memory\s+show\s+(?:\\?["'])?(km_[0-9A-Z]{4,26}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\$\w+)/g)) { out.open = true; out.opened.push(found[1]); }
    if (/kairos-mem(?:\.mjs)?(?:\\?["'])?\s+memory\s+(?:search|timeline|context)\b/.test(command)) out.look = true;
    for (const found of command.matchAll(/knowledge-find\.py(?:\\?["'])?[^\n|;&]*?--(?:show|related)[ =](?:\\?["'])?([\w.-]*(?:ADR|GOT|LES)-\d{3})/gi)) { out.open = true; out.opened.push(found[1].toUpperCase()); }
    for (const found of command.matchAll(new RegExp(`(?:progress-report|journal)\\.py[^\\n|;&]*?--session(?:-id)?[ =](?:\\\\?["'])?(${UUID})`, 'gi'))) { out.open = true; out.opened.push(found[1]); }
  }
  if (name === 'Read' && typeof input?.file_path === 'string') out.file = input.file_path;
  return out;
}

// ---------------------------------------------------------------- one session

export class Session {
  constructor(id = '') {
    this.id = id; this.memories = new Map(); this.cited = new Set(); this.titled = new Set(); this.opened = new Set(); this.filed = new Set();
    this.open = false; this.look = false; this.replied = false; this.control = false;
  }
  inject(text) {
    for (const memory of parseContext(text)) {
      const key = `${memory.source} ${memory.kind} ${memory.id || memory.titles[0]}`;
      if (!this.memories.has(key)) this.memories.set(key, { ...memory, own: Boolean(this.id) && memory.id === this.id });
    }
  }
  answer(text) {
    if (!this.memories.size || !text.trim()) return;  // only what comes after the context
    this.replied = true;
    for (const [key, memory] of this.memories) {
      if (memory.own) continue;
      if (!this.cited.has(key) && cites(text, memory.id)) this.cited.add(key);
      if (!this.titled.has(key) && citesTitle(text, memory.titles)) this.titled.add(key);
    }
    // Control: a document id that nobody injected. If it is as common, a citation proves little.
    if (!this.control) for (const [, id] of text.matchAll(new RegExp(DOCUMENT_ID, 'gi'))) {
      if (![...this.memories.values()].some(memory => memory.id === id.toUpperCase())) { this.control = true; break; }
    }
  }
  tool(name, input) {
    const use = toolUse(name, input);
    this.look ||= use.look;
    this.open ||= use.open;
    if (!this.memories.size) return;
    for (const [key, memory] of this.memories) {
      if (!memory.id || memory.own) continue;
      if (use.opened.includes(memory.id)) this.opened.add(key);
      if (memory.kind === 'technical' && use.file.toUpperCase().includes(memory.id)) this.filed.add(key);
    }
  }
}

// ---------------------------------------------------------------- the transcripts

const segments = path => String(path ?? '').toLowerCase().split(/[\\/]+/).filter(Boolean);
const under = (path, folders) => folders.some(folder => { const a = segments(path), b = segments(folder); return b.length > 0 && b.every((part, index) => a[index] === part); });

function walk(folder) {
  const out = [];
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(path);
  }
  return out;
}

async function records(file, visit, totals) {
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line) continue;
    let record;
    try { record = JSON.parse(line); } catch { totals.unreadable_lines++; continue; }
    if (record && typeof record === 'object') visit(record);
  }
}

async function readClaude(file, totals, seen) {
  if (segments(file).includes('subagents')) return { who: 'subagent' };
  const session = new Session();
  let entry = '', cwd = '', side = false, days = null;
  await records(file, record => {
    entry ||= record.entrypoint ?? '';
    cwd ||= record.cwd ?? '';
    session.id ||= record.sessionId ?? '';
    if (record.isSidechain === true) { side = true; return; }
    if (record.uuid) { if (seen.has(record.uuid)) return; seen.add(record.uuid); }  // copied from another session
    const time = Date.parse(record.timestamp);
    if (time) days = [Math.min(days?.[0] ?? time, time), Math.max(days?.[1] ?? time, time)];
    const hook = record.type === 'attachment' ? record.attachment : null;
    if (hook?.hookEvent === 'SessionStart') {
      if (typeof hook.command === 'string' && hook.command.includes('kairos-mem')) session.hooked = true;
      if (hook.type === 'hook_additional_context') for (const text of [hook.content].flat()) session.inject(text);
      if (hook.type === 'hook_success') {
        let text = hook.stdout;
        try { text = JSON.parse(hook.stdout).hookSpecificOutput?.additionalContext; } catch { /* plain text */ }
        session.inject(text);
      }
    }
    if (record.type === 'assistant' && Array.isArray(record.message?.content)) for (const part of record.message.content) {
      if (part?.type === 'text') session.answer(String(part.text ?? ''));
      if (part?.type === 'tool_use') session.tool(String(part.name ?? ''), part.input);
    }
  }, totals);
  return { who: side ? 'subagent' : entry.startsWith('sdk') ? 'headless' : 'person', cwd, session, days };
}

async function readCodex(file, totals) {
  const session = new Session();
  let meta = null, days = null;
  await records(file, record => {
    const data = record.payload ?? {};
    const time = Date.parse(record.timestamp);
    if (time) days = [Math.min(days?.[0] ?? time, time), Math.max(days?.[1] ?? time, time)];
    if (record.type === 'session_meta' && !meta) { meta = data; session.id = data.id ?? ''; }
    if (record.type !== 'response_item') return;
    if (data.type === 'message') {
      const text = (Array.isArray(data.content) ? data.content : []).map(part => part?.text ?? '').join('\n');
      if (data.role === 'developer') session.inject(text);
      if (data.role === 'assistant') session.answer(text);
    }
    if (data.type === 'function_call' || data.type === 'custom_tool_call') {
      let input = data.arguments ?? data.input ?? '';
      try { const value = JSON.parse(input); if (value && typeof value === 'object') input = value; } catch { /* free text */ }
      session.tool([data.namespace, data.name].filter(Boolean).join('_'), input);
    }
  }, totals);
  const source = meta?.source;
  return { who: source && typeof source === 'object' ? 'subagent' : source === 'exec' || meta?.originator === 'codex_exec' ? 'headless' : 'person', cwd: meta?.cwd ?? '', session, days };
}

// ---------------------------------------------------------------- the counts

const at = (values, share) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] : 0; };
const median = values => { const sorted = [...values].sort((a, b) => a - b), half = sorted.length >> 1; return !sorted.length ? 0 : sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };

function summary(sessions, source) {
  const rows = sessions.map(session => {
    const keys = [...session.memories].filter(([, memory]) => memory.source === source);
    const count = set => keys.filter(([key]) => set.has(key)).length;
    const kind = name => keys.filter(([, memory]) => memory.kind === name);
    return { session, n: keys.length, cited: count(session.cited), titled: count(session.titled), opened: count(session.opened), filed: count(session.filed),
      noId: keys.filter(([, memory]) => !memory.id).length, own: keys.filter(([, memory]) => memory.own).length,
      kinds: Object.fromEntries(['session', 'curated', 'technical'].map(name => [name, [kind(name).length, kind(name).filter(([key]) => session.cited.has(key)).length]])) };
  }).filter(row => row.n);
  const sum = pick => rows.reduce((total, row) => total + pick(row), 0);
  const having = pick => rows.filter(pick).length;
  return {
    sessions_with_context: rows.length,
    sessions_with_context_and_answer: having(row => row.session.replied),
    injected_total: sum(row => row.n), injected_median: median(rows.map(row => row.n)), injected_p90: at(rows.map(row => row.n), 0.9),
    injected_without_id: sum(row => row.noId), injected_own_session: sum(row => row.own),
    sessions_citing: having(row => row.cited), memories_cited: sum(row => row.cited),
    sessions_with_whole_title: having(row => row.titled), memories_with_whole_title: sum(row => row.titled),
    sessions_opening_any: having(row => row.session.open), sessions_opening_injected: having(row => row.opened), memories_opened: sum(row => row.opened),
    sessions_reading_file_of_injected: having(row => row.filed),
    sessions_looking_in_index: having(row => row.session.look),
    sessions_naming_other_document_id: having(row => row.session.control),
    ...Object.fromEntries(['session', 'curated', 'technical'].flatMap(name => [[`injected_${name}`, sum(row => row.kinds[name][0])], [`cited_${name}`, sum(row => row.kinds[name][1])]])),
  };
}

export async function measure({ claude, codex, own = ['kairos'], temp = [tmpdir()] }) {
  const out = {};
  for (const [name, folder, read] of [['claude_code', claude, readClaude], ['codex', codex, readCodex]]) {
    const totals = { files: 0, person: 0, headless: 0, subagent: 0, synthetic: 0, unreadable_lines: 0, days_covered: 0, sessions_with_kairos_mem_hook: 0 };
    const groups = { own_repositories: [], other_repositories: [], headless: [], synthetic: [] };
    const seen = new Set();
    let span = null;
    for (const file of walk(folder)) {
      totals.files++;
      const found = await read(file, totals, seen);
      const synthetic = found.who !== 'subagent' && under(found.cwd, temp);
      totals[synthetic ? 'synthetic' : found.who]++;
      if (found.days) span = [Math.min(span?.[0] ?? found.days[0], found.days[0]), Math.max(span?.[1] ?? found.days[1], found.days[1])];
      if (!found.session || found.who === 'subagent') continue;
      if (found.session.hooked) totals.sessions_with_kairos_mem_hook++;
      const mine = segments(found.cwd).some(part => own.some(prefix => prefix && part.startsWith(prefix.toLowerCase())));
      groups[synthetic ? 'synthetic' : found.who === 'headless' ? 'headless' : mine ? 'own_repositories' : 'other_repositories'].push(found.session);
    }
    if (span) totals.days_covered = Math.ceil((span[1] - span[0]) / 86400000);
    out[name] = { totals, ...Object.fromEntries(Object.entries(groups).map(([group, sessions]) => [group, {
      sessions: sessions.length, kairos_mem: summary(sessions, 'kairos_mem'), custom_agents: summary(sessions, 'custom_agents'),
    }])) };
  }
  return out;
}

// ---------------------------------------------------------------- characters / 4

const PROSE = {
  es: ['La copia de seguridad se hace cada noche y se comprueba restaurándola en una base de datos vacía, porque una copia que nadie ha restaurado todavía no es una copia. ',
    'Decidimos que el servidor rechace las peticiones demasiado grandes antes de leerlas enteras; así, un cliente equivocado no agota la memoria de los demás. ',
    'Cuando el índice tarda más de lo previsto, la búsqueda sigue respondiendo con los resultados léxicos y avisa de que faltan los semánticos. ',
    'Quedó pendiente revisar los permisos de la cuenta técnica, medir cuánto tarda la migración y explicar en la guía qué ocurre si se interrumpe a la mitad. '],
  en: ['The backup runs every night and is checked by restoring it into an empty database, because a backup that nobody has restored yet is not a backup. ',
    'We decided that the server refuses requests that are too large before reading them whole, so a mistaken client cannot use up the memory of the others. ',
    'When the index takes longer than expected, the search keeps answering with the lexical results and says that the semantic ones are missing. ',
    'It is still pending to review the permissions of the technical account, to measure how long the migration takes and to explain what happens if it stops halfway. '],
};
const LIST = {
  es: ['- Añadir una prueba que falle si falta el índice\n', '- Comprobar que el borrado también limpia la caché\n', '- Traducir la guía de instalación y la de actualización\n', '- Avisar cuando la sesión esté a punto de caducar\n'],
  en: ['- Add a test that fails when the index is missing\n', '- Check that the deletion also clears the cache\n', '- Translate the installation guide and the upgrade guide\n', '- Warn when the session is about to expire\n'],
};
const INDEX = {
  es: ['- [decision · validada] El límite de peticiones se cuenta por credencial y no por dirección (km_01KDB7Q2M4X8Z9R3T5V6W7Y8A1)\n', '- 2026-11-03 · copias-verificadas · 12 turno(s); 3 commits: corrige la rotación · sesión: 7b1f4c2e-93ad-4e58-a6d0-52c8e1f09b37\n',
    '- [lesson · regla] Las migraciones solo añaden columnas; nunca se borra un volumen (km_01KDC1N5P7S9V2X4Z6B8D0F3H5)\n', '  decisiones (citas): se mantiene el puerto; la caché dura diez minutos (+2)\n'],
  en: ['- [decision · validated] The request limit is counted per credential and not per address (km_01KDB7Q2M4X8Z9R3T5V6W7Y8A1)\n', '- 2026-11-03 · verified-backups · 12 turn(s); 3 commits: fix the rotation · session: 7b1f4c2e-93ad-4e58-a6d0-52c8e1f09b37\n',
    '- [lesson · rule] Migrations only add columns; a volume is never deleted (km_01KDC1N5P7S9V2X4Z6B8D0F3H5)\n', '  decisions (quotes): the port stays; the cache lasts ten minutes (+2)\n'],
};
const fill = (parts, size) => { let text = ''; for (let index = 0; text.length < size; index++) text += parts[index % parts.length]; return text.slice(0, size).trimEnd(); };
export function syntheticTexts() {
  const out = [];
  for (const language of ['es', 'en']) for (const [shape, parts, sizes] of [['prose', PROSE, [200, 1000, 4000]], ['list', LIST, [400, 1500]], ['index', INDEX, [600, 2000, 4000]]])
    for (const size of sizes) out.push({ language, shape, text: fill(parts[language], size) });
  return out;
}

const round = (value, digits = 3) => Number(value.toFixed(digits));
// error > 0: characters / 4 gives more tokens than there are; error < 0: it falls short.
export function errors(rows) {
  const signed = rows.map(row => (row.characters / 4 - row.tokens) / row.tokens);
  const characters = rows.reduce((sum, row) => sum + row.characters, 0), tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  return { texts: rows.length, characters, tokens, characters_per_token: round(characters / tokens), lowest_characters_per_token: round(Math.min(...rows.map(row => row.characters / row.tokens))),
    mean_error: round(signed.reduce((sum, value) => sum + value, 0) / signed.length), mean_absolute_error: round(signed.reduce((sum, value) => sum + Math.abs(value), 0) / signed.length),
    worst_error: round(signed.reduce((worst, value) => (Math.abs(value) > Math.abs(worst) ? value : worst), 0)), falls_short_in: signed.filter(value => value < 0).length };
}

export function estimator({ model = 'haiku', check = '', count } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'measure-usage-'));
  let calls = 0;
  const ask = count ?? ((text, name) => {
    // Nothing of the user goes in: no settings, no hooks, no tools, no MCP servers, no saved session.
    const run = spawnSync('claude', ['-p', '--model', name, '--output-format', 'json', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--system-prompt', 'Answer-only-OK'],
      { cwd: folder, input: `Answer OK.\n<text>\n${text}\n</text>`, encoding: 'utf8', timeout: 120000, windowsHide: true });
    let usage;
    try { usage = JSON.parse(run.stdout).usage; } catch { throw new Error(`the call to claude failed (exit ${Number(run.status)})`); }
    const total = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((sum, key) => sum + (Number(usage?.[key]) || 0), 0);
    if (!total) throw new Error('the answer has no token count');
    return total;
  });
  const tokens = (text, name) => { if (++calls > 20) throw new Error('more than 20 calls'); return ask(text, name); };
  try {
    const base = tokens('x', model) - 1;
    const rows = syntheticTexts().map(item => ({ ...item, characters: item.text.length, tokens: tokens(item.text, model) - base }));
    const of = pick => errors(rows.filter(pick));
    const out = {};
    for (const language of ['es', 'en']) {
      out[language] = { all: of(row => row.language === language) };
      for (const shape of ['prose', 'list', 'index']) out[language][shape] = of(row => row.language === language && row.shape === shape);
    }
    if (check) {
      const second = tokens('x', check) - 1;
      for (const language of ['es', 'en']) {
        const text = syntheticTexts().filter(item => item.language === language).map(item => item.text).join('\n');
        out[language].second_model = errors([{ characters: text.length, tokens: tokens(text, check) - second }]);
      }
    }
    return { calls, ...out };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- command line

export async function main(args, write = text => process.stdout.write(text)) {
  const options = { claude: join(homedir(), '.claude', 'projects'), codex: join(homedir(), '.codex', 'sessions') };
  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    if (name === '--help') { write(HELP); return 0; }
    if (name === '--estimator') { options.estimator = true; continue; }
    if (!['--claude', '--codex', '--own', '--temp', '--model', '--check'].includes(name) || args[index + 1] === undefined) { write(HELP); return 2; }
    const value = args[++index];
    options[name.slice(2)] = ['--own', '--temp'].includes(name) ? value.split(',').filter(Boolean) : value;
  }
  write(JSON.stringify(options.estimator ? estimator(options) : await measure(options), null, 2) + '\n');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The message of an unexpected error may carry a path: only its kind is said.
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { process.stderr.write(`measure-usage: failed (${error?.code ?? error?.name ?? 'error'})\n`); process.exitCode = 1; });
}
