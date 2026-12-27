// kairos-mem command line. The contract commands (version, status, call, token) follow
// contracts/cli/v1: stdout carries exactly one JSON object, the result or a typed error, and the
// exit code is fixed per error code. Diagnostics go to stderr. No output ever carries a token,
// except the stdout of `token`.
import { t } from './lang.mjs';
import { join, resolve } from 'node:path';
import { ContractError, usage } from './errors.mjs';
import { scrubMessage, scrubValue } from './secrets.mjs';
import { CONTRACT, VERSION } from './version.mjs';
import { readBinding } from './binding.mjs';
import { kairosFetch } from './net.mjs';
import { canonicalResource } from './paths.mjs';
import { credentialFor, envCredential, isExpired, readStored } from './tokens.mjs';
import { fetchAuthMe, readCache, serverFields } from './authme.mjs';
import { MCPClient, WRITE_TOOLS } from './mcp.mjs';
import { coveredByOAuthScopes, forbiddenCode, requiredFor } from './permissions.mjs';
import { MAX_REQUEST } from './http.mjs';
import { projectSettings } from './settings.mjs';

const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 600000;
const HUMAN_COMMANDS = new Set(['queue']);
const SCOPES = ['read', 'write'];

// Options each command accepts: true takes a value, false is a flag.
const OPTIONS = {
  version: { json: false },
  status: { json: false, root: true, online: false, 'session-id': true, 'session-at': true },
  call: { json: false, root: true, project: true, 'expect-resource': true, 'timeout-ms': true },
  token: { resource: true },
  setup: { root: true, url: true, project: true, capture: true, context: true, client: true, join: false, replace: false, yes: false, json: false },
  doctor: { root: true, online: false, json: false },
  sync: { root: true, max: true, resolve: true, 'retry-rejected': false, background: false, json: false },
  login: { root: true, url: true, device: false, scope: true, 'no-browser': false, json: false },
  logout: { root: true, url: true, json: false },
};

// F3: the Kairos url comes from --url or from the project binding.
async function urlAndProject(options, context) {
  if (options.url) return { url: options.url, projectId: null };
  const { projectSettings } = await import('./settings.mjs');
  const settings = projectSettings(resolve(options.root ?? context.cwd));
  const binding = readBinding(settings.project_root ?? resolve(options.root ?? context.cwd));
  if (!binding) throw usage('pass --url, or link the project first with kairos-mem setup --url URL --project ID --yes');
  return { url: binding.resource, projectId: binding.project_id };
}

async function loginCommand(options, positional, context) {
  if (positional.length) throw usage('login takes no arguments');
  const { url, projectId } = await urlAndProject(options, context);
  const scope = options.scope === undefined || options.scope === 'write' ? 'read write' : options.scope === 'read' ? 'read' : null;
  if (!scope) throw usage('--scope must be read or write');
  const { login } = await import('./auth/login.mjs');
  return login({ url, projectId, scope, useDevice: Boolean(options.device), env: context.env, fetcher: context.fetcher,
    say: text => context.stderr.write(text + '\n'), ...(options['no-browser'] ? { browser: () => false } : {}) });
}

async function logoutCommand(options, positional, context) {
  if (positional.length) throw usage('logout takes no arguments');
  const { url } = await urlAndProject(options, context);
  const { logout } = await import('./auth/login.mjs');
  return logout({ url, env: context.env, fetcher: context.fetcher });
}

// Uploads the local memory to Kairos (needs the binding and a session).
async function syncCommand(options, positional, context) {
  if (options.resolve ? positional.length !== 1 || !['keep-local', 'take-remote'].includes(positional[0]) : positional.length) {
    throw usage('use sync --resolve <id> keep-local|take-remote');
  }
  const root = resolve(options.root ?? context.cwd);
  const { projectSettings } = await import('./settings.mjs');
  const settings = projectSettings(root);
  const { openStore } = await import('./store.mjs');
  const store = openStore(settings.project_root ?? root, { env: context.env });
  const scrub = budgetMs => { try { store.scrub({ budgetMs }); } catch { /* busy: the next time */ } };
  // First, so that the entry goes up once, already with its summary.
  if (options.background && settings.journal.ai_summary) await (await import('./journal/ai.mjs')).summarise(settings.project_root ?? root, { env: context.env });
  // Before anything that needs a session: the hooks also start it only for this.
  if (!options.background && store.scrubPending()) context.stderr.write(t('Looking for secrets in what is already kept. It can take a while, only this time.\n', 'Buscando secretos en lo ya guardado. Puede tardar un poco, solo esta vez.\n'));
  scrub(20000);
  const team = await import('./memory/team.mjs');
  try { team.clearOldLinks(context.env); } catch { /* busy: the next time */ }
  const binding = readBinding(settings.project_root ?? root);
  if (!binding) throw usage('sync needs the Kairos binding in .kairos/project.json: run kairos-mem setup --url URL --project ID --yes');
  const credential = credentialFor(binding.resource, context.env);
  if (!credential || isExpired(credential, context.now())) try { team.clearTeam(store); } catch { /* busy: the next time */ }
  if (!credential) throw new ContractError('not_logged_in', `there is no session for ${binding.resource}: run kairos-mem login`);
  context.secrets.push(credential.token);
  if (isExpired(credential, context.now())) throw new ContractError('expired', 'the session expired: run kairos-mem login');
  const max = options.max === undefined ? 50 : Number(options.max);
  if (!/^\d+$/.test(options.max ?? '50') || !Number.isInteger(max) || max < 1 || max > 1000) throw usage('--max must be an integer from 1 to 1000');
  const { syncPass, retryRejected } = await import('./memory/sync.mjs');
  const { serverFor } = await import('./memory/server.mjs');
  let release = null;
  if (options.background) {
    // Started by a hook: one at a time, and not again within 60 s of the last pass.
    const { readSyncState } = await import('./memory/sync.mjs');
    const last = Date.parse(readSyncState(store).last_sync_at ?? '');
    if (Number.isFinite(last) && context.now() - last < 60000) return { skipped: 'recent' };
    const until = Date.parse(readSyncState(store).retry_until ?? '');
    if (Number.isFinite(until) && context.now() < until) return { skipped: 'retry_after', until: readSyncState(store).retry_until };
  }
  const { acquire, RENEWED_LEASE_MS } = await import('./lockfile.mjs');
  store.ensure();
  try { release = acquire(join(store.dir, 'sync.lock'), { timeoutMs: options.background ? 0 : 10000, leaseMs: RENEWED_LEASE_MS }); }
  catch (error) { if (!options.background) throw new ContractError('transient', `the sync of this project cannot be locked (${error.message}): delete that path and try again`); }
  if (!release) {
    if (options.background) return { skipped: 'busy' };
    throw new ContractError('transient', 'another sync of this project is running; try again');
  }
  try {
    const retried = options['retry-rejected'] ? retryRejected(store) : 0;
    const resolution = options.resolve ? { id: options.resolve, choice: positional[0] } : null;
    // Never asked, such as with KAIROS_MEM_TOKEN: the sync has to know whether Kairos gives the state of the entries.
    if (!readCache(binding.resource, context.env)) try { await fetchAuthMe(credential, { env: context.env, fetcher: context.fetcher }); } catch { /* the sync says what fails */ }
    const server = serverFor(settings.project_root ?? root, { env: context.env, fetcher: context.fetcher });
    const report = await syncPass(store, server,
      { max: options.max === undefined ? undefined : max, captureOn: settings.capture !== 'off', resolution });
    // Who can only read uploads no entries, but Kairos does take the counts.
    if ((!report.stopped || report.stopped.code === 'insufficient_scope') && settings.capture !== 'off') try { await (await import('./memory/usage.mjs')).uploadUsage(store, server); } catch { /* the entries are up; the counts wait */ }
    // Only for a project whose context gives them. After a cut or with a busy server, the next pass.
    if (settings.context === 'off' || !settings.journal.on) try { team.clearTeam(store); } catch { /* busy: the next pass */ }
    else if (!['transient', 'uncertain'].includes(report.stopped?.code)) {
      const { knownItems } = await import('./memory/sync.mjs'), { envCredential, readStored } = await import('./tokens.mjs');
      await team.pullTeam(store, server, { folder: resolve(settings.project_root ?? root), ownIds: () => knownItems(store, binding.project_id), allowed: () => {
        const link = readBinding(settings.project_root ?? root), session = link && (envCredential(context.env) ?? readStored(link.resource, { checkPermissions: false }));
        return link?.resource === binding.resource && link.project_id === binding.project_id && Boolean(session) && !isExpired(session, context.now());
      } });
    }
    scrub(2000);  // the uploads that were cut and ended now
    return { ...report, ...(retried ? { retried_rejected: retried } : {}) };
  } finally { release?.(); }
}

// T-32: read-only diagnosis; always exit 0.
async function doctorCommand(options, positional, context) {
  if (positional.length) throw usage('doctor takes no arguments');
  const { doctor, renderDoctor } = await import('./doctor.mjs');
  const report = await doctor(resolve(options.root ?? context.cwd), { env: context.env, online: Boolean(options.online), fetcher: context.fetcher, now: context.now() });
  return options.json ? report : { __text: renderDoctor(report) };
}

// T-31: preview by default, --yes applies.
async function setup(options, positional, context) {
  if (positional.length) throw usage('setup takes no arguments');
  const { planSetup, applySetup, previewSetup } = await import('./setup.mjs');
  const plan = planSetup(options.root ?? context.cwd, { url: options.url, project: options.project, capture: options.capture, context: options.context, join: Boolean(options.join) }, { env: context.env });
  // Without the plugin: register the capture in each client and, with a binding, the Kairos MCP (T-31b).
  let registration = null;
  if (options.client) {
    const { planRegistration, toolProfile, CLIENTS } = await import('./register.mjs');
    const clients = options.client === 'all' ? CLIENTS : options.client.trim().split(/[\s,]+/);  // PowerShell turns a,b into "a b"
    const { fileURLToPath } = await import('node:url');
    const bin = fileURLToPath(new URL('../bin/kairos-mem.mjs', import.meta.url));
    const url = plan.project.url ?? null;
    registration = planRegistration(clients, url, { env: context.env, replace: Boolean(options.replace), all: options.client === 'all', bin, profile: Boolean(url) && toolProfile(readCache(url, context.env)) });
  }
  const clientChanges = registration ? registration.changes.map(({ client, path, action }) => ({ client, path, action })) : [];
  if (!options.yes) return { ...previewSetup(plan), ...(registration ? { clients: clientChanges, next_steps: registration.steps } : {}),
    ...(clientChanges.length && !plan.changes.length ? { status: 'preview' } : {}) };
  const applied = applySetup(plan, { env: context.env });
  if (!registration) return applied;
  const { applyRegistration } = await import('./register.mjs');
  const written = applyRegistration(registration);
  return { ...applied, status: applied.status === 'unchanged' && !written.length ? 'unchanged' : 'applied', clients: written, next_steps: registration.steps };
}

function parse(command, args) {
  const allowed = OPTIONS[command], options = {}, positional = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (!Object.hasOwn(allowed, name)) throw usage(`${command} does not take --${name}`);
    if (Object.hasOwn(options, name)) throw usage(`--${name} given twice`);
    if (!allowed[name]) { if (inline !== undefined) throw usage(`--${name} takes no value`); options[name] = true; continue; }
    const value = inline ?? args[++index];
    if (value === undefined || value === '') throw usage(`--${name} needs a value`);
    options[name] = value;
  }
  return { options, positional };
}

const requireJSON = (command, options) => { if (!options.json) throw usage(`${command} is a contract command: pass --json`); };
const rfc3339 = value => value === null ? null : new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');

function version(options, positional) {
  requireJSON('version', options);
  if (positional.length) throw usage('version takes no arguments');
  // `contracts` is additive (CLI contract v1, «Evolución»): consumers negotiate each contract by its key.
  return { version: VERSION, contract: CONTRACT, contracts: { cli: CONTRACT, memory: '1', enricher: '1' } };
}

async function status(options, positional, context) {
  requireJSON('status', options);
  if (positional.length) throw usage('status takes no arguments');
  const root = resolve(options.root ?? context.cwd);
  const settings = projectSettings(root);
  const captured = await sessionField(options, settings.project_root, context);
  return { ...await connection(options, root, settings, context), ...captured };
}

// `session_captured` is only answered when asked: it is about one session, not about the project.
async function sessionField(options, projectRoot, context) {
  const sessionId = options['session-id'], moment = options['session-at'];
  if (sessionId === undefined) { if (moment !== undefined) throw usage('--session-at goes with --session-id'); return {}; }
  if (sessionId.length > 200) throw usage('--session-id is longer than 200 characters');
  if (moment !== undefined && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(moment) || Number.isNaN(Date.parse(moment)))) {
    throw usage('--session-at must be an RFC 3339 date and time');
  }
  if (!projectRoot) return { session_captured: null };
  const { sessionCaptured } = await import('./journal/trace.mjs');
  let store = null;
  try { store = (await import('./store.mjs')).openStore(projectRoot, { env: context.env }); } catch { /* the other traces still count */ }
  return { session_captured: sessionCaptured(projectRoot, sessionId, { env: context.env, at: moment === undefined ? null : Date.parse(moment), now: context.now(), store }) };
}

async function connection(options, root, settings, context) {
  const binding = readBinding(settings.project_root ?? root);
  const empty = { logged_in: false, resource: binding?.resource ?? null, project_id: binding?.project_id ?? null, scopes: [],
    expires_at: null, capture: settings.capture !== 'off', kind: null, permissions: null, features: null, checked_at: null };
  if (!binding) return empty;
  let credential;
  try { credential = credentialFor(binding.resource, context.env); }
  catch (error) { if (error.code === 'not_logged_in') return empty; throw error; }
  if (!credential || isExpired(credential, context.now())) return empty;
  context.secrets.push(credential.token);
  if (options.online) await fetchAuthMe(credential, { env: context.env, fetcher: context.fetcher });
  const server = serverFields(readCache(binding.resource, context.env), binding.project_id);
  const expires = credential.expires_at ?? (typeof server.key_expires_at === 'string' && !Number.isNaN(Date.parse(server.key_expires_at)) ? server.key_expires_at : null);
  if (expires !== null && Date.parse(expires) <= context.now()) return empty;
  const scopes = credential.scopes ?? SCOPES.filter(scope => server.key_scopes?.includes(scope));
  return { ...empty, logged_in: true, scopes, expires_at: rfc3339(expires), kind: server.kind,
    permissions: server.permissions, features: server.features, checked_at: server.checked_at };
}

async function readArguments(stdin) {
  if (stdin.isTTY) throw usage('call reads the tool arguments as one JSON object from stdin');
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > MAX_REQUEST) throw usage(`the tool arguments are larger than ${MAX_REQUEST} bytes`);
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw usage('stdin must be one JSON object'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw usage('stdin must be one JSON object');
  return value;
}

async function call(options, positional, context) {
  requireJSON('call', options);
  if (positional.length !== 1 || !TOOL.test(positional[0])) throw usage('call needs exactly one tool name, such as search');
  const tool = positional[0];
  context.tool = tool;
  let timeout = DEFAULT_TIMEOUT_MS;
  if (options['timeout-ms'] !== undefined) {
    timeout = Number(options['timeout-ms']);
    if (!/^\d+$/.test(options['timeout-ms']) || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) throw usage(`--timeout-ms must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
  }
  const expected = options['expect-resource'] === undefined ? null : canonicalResource(options['expect-resource']);
  if (options['expect-resource'] !== undefined && !expected) throw usage('--expect-resource must be an http(s) URL');
  const deadline = context.now() + timeout;
  const args = await readArguments(context.stdin);
  const root = resolve(options.root ?? context.cwd);
  const binding = readBinding(projectSettings(root).project_root ?? root);
  if (!binding) throw new ContractError('resource_mismatch', 'there is no project binding (.kairos/project.json) at the root; run kairos-mem setup; nothing was sent');
  // The binding is read once: what is compared here is where the request goes. The message names no address,
  // because the caller may write it to a shared log.
  if (expected && expected !== binding.resource) {
    throw new ContractError('resource_mismatch', 'the project is bound to another Kairos instance than --expect-resource; nothing was sent');
  }
  if (options.project !== undefined && options.project !== binding.project_id) {
    throw new ContractError('resource_mismatch', `--project ${options.project} does not match the binding ${binding.project_id}; nothing was sent`);
  }
  const credential = credentialFor(binding.resource, context.env);
  if (!credential) throw new ContractError('not_logged_in', `there is no session for ${binding.resource}: run kairos-mem login`);
  context.secrets.push(credential.token);
  if (isExpired(credential, context.now())) throw new ContractError('expired', 'the session expired: run kairos-mem login');
  if (credential.scopes && !coveredByOAuthScopes(requiredFor(tool), credential.scopes)) {
    throw new ContractError('insufficient_scope', `${tool} needs ${requiredFor(tool).join(' and ')} and the token does not have it: run kairos-mem login --scope write; nothing was sent`);
  }
  const client = new MCPClient(credential, { fetcher: context.fetcher, deadline });
  await client.initialize();
  try { return scrubValue(await client.callTool(tool, args), [credential.token]); }
  catch (error) {
    if (!(error instanceof ContractError) || error.code !== 'rejected' || error.httpStatus !== 403) throw error;
    // Which 403: the token lacks the permission (6) or the project took it away (7)? Decided with
    // key.scopes of /v1/auth/me (cached, or read once now), never with the body.
    let cache = readCache(binding.resource, context.env);
    if (!cache) { try { cache = await fetchAuthMe(credential, { env: context.env, fetcher: context.fetcher }); } catch { cache = null; } }
    if (forbiddenCode(tool, cache?.answer?.key?.scopes) === 'insufficient_scope') {
      throw new ContractError('insufficient_scope', `the token lacks what ${tool} needs (${requiredFor(tool).join(', ')}): run kairos-mem login --scope write`,
        { httpStatus: 403, serverCode: error.serverCode });
    }
    throw error;
  }
}

function token(options, positional, context) {
  if (positional.length) throw usage('token takes no arguments');
  if (!options.resource) throw usage('token needs --resource <url>');
  const resource = canonicalResource(options.resource);
  if (!resource) throw usage('--resource must be an http(s) URL');
  // Only a token from `kairos-mem login` is handed out: a CI credential in KAIROS_MEM_TOKEN
  // already belongs to the caller, and repeating it here would only copy a secret around.
  if (envCredential(context.env)) throw new ContractError('not_logged_in', 'token hands out only the token of kairos-mem login, not KAIROS_MEM_TOKEN');
  const credential = readStored(resource);
  if (!credential || credential.expires_at === null) throw new ContractError('not_logged_in', `there is no session for ${resource}: run kairos-mem login`);
  if (isExpired(credential, context.now())) throw new ContractError('expired', 'the session expired: run kairos-mem login');
  return { token: credential.token, expires_at: rfc3339(credential.expires_at) };
}

const HELP = `usage: kairos-mem <command>

  setup     link the project, change its settings or register the clients (preview; --yes applies)
            --join brings in the memory from before the project was linked
  login     log in to Kairos           logout   revoke the session
  sync      send the local memory      doctor   check the installation (--online: also Kairos)
  memory    search, show, timeline, validate, correct, promote, supersede, forget, dedupe,
            candidates, review, export, import, view, status, save, context, journal
  version, status, call, token         the contract for other programs (--json)

https://github.com/daycry/kairos-mem/blob/HEAD/docs/cli.md
`;

const COMMANDS = { version, status, call, token, setup, doctor: doctorCommand, sync: syncCommand, login: loginCommand, logout: logoutCommand };

// Runs one command and returns {stdout, exit}; `stdout` is the object to print, or undefined.
export async function run(argv, context = {}) {
  const ctx = { cwd: process.cwd(), env: process.env, stdin: process.stdin, stderr: process.stderr,
    fetcher: kairosFetch, now: () => Date.now(), ...context, secrets: [] };
  const [command, ...rest] = argv;
  try {
    if (['help', '--help', '-h'].includes(command)) return { stdout: undefined, text: HELP, exit: 0 };
    if (!command) { ctx.stderr.write(HELP); throw usage('no command given'); }
    if (command === '--version') return { stdout: undefined, text: VERSION + '\n', exit: 0 };
    if (HUMAN_COMMANDS.has(command)) throw usage(`${command} is not available yet in kairos-mem ${VERSION}`);
    if (command === 'memory') {
      if (rest[0] === 'sync') return run(rest, ctx);
      const { runMemory } = await import('./memory-cli.mjs');
      const { stdout, text } = await runMemory(rest, ctx);
      return { stdout, text, exit: 0 };
    }
    if (command === 'hook') {
      const { runHook } = await import('./hook.mjs');
      return { stdout: undefined, exit: await runHook(rest, ctx) };
    }
    if (!Object.hasOwn(COMMANDS, command)) throw usage(`unknown command ${command}`);
    const { options, positional } = parse(command, rest);
    const result = await COMMANDS[command](options, positional, ctx);
    if (result && typeof result.__text === 'string') return { stdout: undefined, text: result.__text, exit: 0 };
    return { stdout: result, exit: 0 };
  } catch (error) {
    if (error instanceof ContractError) return { stdout: error.toJSON(ctx.secrets), exit: error.exitCode };
    ctx.stderr.write(`kairos-mem: unexpected error: ${scrubMessage(error?.stack ?? error, ctx.secrets)}\n`);
    // A bug is not a contract error, but the consumer still gets one typed object: a write that may
    // have gone out is `uncertain` (reconcile, never drop); anything else is `transient`.
    const write = command === 'call' && WRITE_TOOLS.has(ctx.tool);
    const fallback = new ContractError(write ? 'uncertain' : 'transient', 'unexpected internal error in kairos-mem; see stderr');
    return { stdout: fallback.toJSON(), exit: fallback.exitCode };
  }
}

