// Enrichers (memory contract, extension `enricher: "1"`): another plugin adds data of its domain
// to a session entry when it is materialized, never at teardown. custom-agents adds the
// initiative, the tasks that changed state and the closed usage-meter markers. An enricher that
// fails, times out or answers garbage never blocks the entry: it only adds a warning.
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolvedFile } from '../discover.mjs';
import { isAbsolute, join } from 'node:path';
import { kairosHome } from '../paths.mjs';
import { redact } from '../redact.mjs';
import { t } from '../lang.mjs';
import { childEnv, windowsProgram } from '../programs.mjs';

export const ENRICHER_CONTRACT = '1';
export const ENRICHER_TIMEOUT_MS = 2000;
const OUTPUT_MAX = 64 * 1024;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const BATCH = /\.(cmd|bat)$/i;
const text = (value, max = 200) => typeof value === 'string' ? redact(value).slice(0, max) : null;

export function listEnrichers({ home = kairosHome() } = {}) {
  const dir = join(home, 'enrichers');
  let names;
  try { names = readdirSync(dir).filter(name => name.endsWith('.json')).sort(); } catch { return []; }
  const enrichers = [];
  for (const name of names) {
    try {
      const data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const command = data?.command;
      if (data?.contract !== ENRICHER_CONTRACT || !Array.isArray(command) || !command.length || !command.every(arg => typeof arg === 'string')) continue;
      // argv only, absolute program, never a batch shim (cmd.exe does not escape & ^ %, CWE-78),
      // judged on the resolved name and launched by it («x.cmd\.» resolves to the .cmd).
      const program = isAbsolute(command[0]) ? resolvedFile(command[0]) : null;
      if (!program || BATCH.test(program)) continue;
      enrichers.push({ name: name.slice(0, -5), command: [program, ...command.slice(1)] });
    } catch { /* an unreadable registration is ignored */ }
  }
  return enrichers;
}

function killTree(child) {
  if (process.platform === 'win32') spawnSync(windowsProgram('System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], { env: childEnv(), windowsHide: true });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } }
}

function run(enricher, input, timeoutMs) {
  return new Promise(resolvePromise => {
    let child;
    try {
      child = spawn(enricher.command[0], enricher.command.slice(1), { env: childEnv(), shell: false, windowsHide: true, detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (error) { resolvePromise({ error: t(`could not be started (${error.code ?? 'error'})`, `no se pudo lanzar (${error.code ?? 'error'})`) }); return; }
    let out = Buffer.alloc(0), done = false;
    const finish = result => { if (!done) { done = true; clearTimeout(timer); resolvePromise(result); } };
    const timer = setTimeout(() => { killTree(child); finish({ error: t(`no answer in ${timeoutMs / 1000} s`, `sin respuesta en ${timeoutMs / 1000} s`) }); }, timeoutMs);
    child.on('error', error => finish({ error: t(`could not be started (${error.code ?? 'error'})`, `no se pudo lanzar (${error.code ?? 'error'})`) }));
    child.stdout.on('data', chunk => { out = Buffer.concat([out, chunk]); if (out.length > OUTPUT_MAX) { killTree(child); finish({ error: t('answer too large', 'respuesta demasiado grande') }); } });
    child.on('close', code => {
      if (code !== 0) return finish({ error: t(`exited with ${code}`, `salió con ${code}`) });
      try { finish({ data: JSON.parse(out.toString('utf8')) }); } catch { finish({ error: t('the answer is not JSON', 'la respuesta no es JSON') }); }
    });
    child.stdin.on('error', () => { /* it may exit without reading */ });
    child.stdin.end(JSON.stringify(input));
  });
}

function validate(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: t('the answer is not an object', 'la respuesta no es un objeto') };
  const out = {};
  if (typeof data.iniciativa === 'string' && SLUG.test(data.iniciativa)) out.iniciativa = data.iniciativa;
  if (data.regla_iniciativa === 'vigente') out.regla_iniciativa = 'vigente';
  if (Array.isArray(data.tareas_cambiadas)) {
    out.tareas_cambiadas = data.tareas_cambiadas.slice(0, 50).filter(item => item && typeof item === 'object' && typeof item.id === 'string')
      .map(item => ({ iniciativa: text(item.iniciativa, 120) ?? '', id: text(item.id, 40), titulo: text(item.titulo) ?? '', antes: text(item.antes, 60) ?? '—', ahora: text(item.ahora, 60) ?? '' }));
  }
  if (Array.isArray(data.marcadores_cerrados)) out.marcadores_cerrados = data.marcadores_cerrados.filter(item => typeof item === 'string').slice(0, 50).map(item => text(item));
  return { data: out };
}

// The deadline is 2 s. Only inside Node's test runner (NODE_TEST_CONTEXT) may a test widen it,
// for tests that need an enricher to answer on a loaded machine (as spec §14.4 does for I/O).
function deadline() {
  const wanted = Number(process.env.KAIROS_MEM_TEST_ENRICHER_TIMEOUT_MS);
  return process.env.NODE_TEST_CONTEXT && Number.isFinite(wanted) && wanted >= ENRICHER_TIMEOUT_MS ? Math.min(wanted, 60000) : ENRICHER_TIMEOUT_MS;
}

// Runs every registered enricher in name order. Returns the merged fields and the warnings.
export async function enrich(input, { home, timeoutMs = deadline() } = {}) {
  const merged = { avisos: [] };
  for (const enricher of listEnrichers({ home })) {
    const result = await run(enricher, input, timeoutMs);
    const checked = result.error ? result : validate(result.data);
    if (checked.error) { merged.avisos.push(t(`enricher ${enricher.name}: ${checked.error}; entry without its data`, `enriquecedor ${enricher.name}: ${checked.error}; entrada sin sus datos`)); continue; }
    for (const [key, value] of Object.entries(checked.data)) if (merged[key] === undefined) merged[key] = value;
  }
  return merged;
}
