// F3: `kairos-mem login` and `logout` (Kairos OAuth clients contract §3 to §6, 6227b5a).
// The only first-party client is `kairos-mem`: public, no secret, loopback with PKCE S256 at the
// exact path /callback (127.0.0.1, or [::1] when IPv4 cannot listen), or the device flow (RFC
// 8628). The resource is always <url>. The token goes to the private store; it is never printed.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { ContractError } from '../errors.mjs';
import { httpError, readBody, retryAfter } from '../http.mjs';
import { kairosFetch } from '../net.mjs';
import { canonicalResource, plainHttp } from '../paths.mjs';
import { childEnv, windowsProgram } from '../programs.mjs';
import { knownSecret, scrubSecrets, serverCodeOf } from '../secrets.mjs';
import { readStored, removeToken, replaceToken } from '../tokens.mjs';
import { clearTeamOf } from '../memory/team.mjs';
import { fetchAuthMe, readCache, serverFields } from '../authme.mjs';
import { t } from '../lang.mjs';

export const CLIENT_ID = 'kairos-mem';
export const CALLBACK_PATH = '/callback';
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_EXPIRES_S = 100 * 365 * 24 * 3600;  // a date can hold it
const b64url = buffer => buffer.toString('base64url');
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export const pkce = () => { const verifier = b64url(randomBytes(48)); return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }; };

// Opens the default browser without a shell: on Windows explorer.exe takes the URL as one
// argument, so the & of the query never reaches cmd.exe (CWE-78). It is started by its whole path: by its name,
// one in the project folder would run instead.
export const browserCommand = (url, platform = process.platform) =>
  [platform === 'win32' ? windowsProgram('explorer.exe') : platform === 'darwin' ? 'open' : 'xdg-open', [url], { env: childEnv(), detached: true, stdio: 'ignore', windowsHide: true }];

export function openBrowser(url) {
  const [command, args, options] = browserCommand(url);
  try {
    const child = spawn(command, args, options);
    child.on('error', () => { /* no browser here: the URL was already printed; --device works without one */ });
    child.unref();
    return true;
  } catch { return false; }
}

// An address that was refused before connecting (connect.mjs) says so itself.
const unreachable = error => error instanceof ContractError ? error : new ContractError('transient', 'Kairos could not be reached');

// The answer is an object, or {} if it is anything else. One that is cut is no answer.
async function postForm(fetcher, url, fields, { timeoutMs = 15000 } = {}) {
  let response;
  try {
    response = await fetcher(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(fields).toString() });
  } catch (error) { throw unreachable(error); }
  let body = null;
  try { body = JSON.parse(await readBody(response, 65536)); }
  catch (error) { if (!(error instanceof SyntaxError) && !error?.tooLarge) throw new ContractError('transient', 'the answer of Kairos was cut'); }
  if (!body || typeof body !== 'object') body = {};
  return { status: response.status, body, retryAfter: retryAfter(response, body) };
}

// An address that the server gives, written as a URL (no control characters reach the terminal), or null if it
// is not of the same server.
const ownAddress = (resource, value) => typeof value === 'string' && canonicalResource(value) && new URL(value).origin === new URL(resource).origin ? new URL(value).href : null;

// The addresses of this login, from what Kairos publishes (RFC 8414; contract §1). Asked before opening the
// browser: a server without it, or one that knows itself by another address, shows an error page there, and
// the login would wait for nothing until its limit. Only addresses of the same server are taken.
async function discover(fetcher, resource, { timeoutMs = 15000 } = {}) {
  let response, found;
  try {
    response = await fetcher(`${resource}/.well-known/oauth-authorization-server`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
    if (response.status === 200) found = await readBody(response, 65536);
  } catch (error) { if (!error?.tooLarge) throw unreachable(error); }
  if (response.status === 429 || response.status >= 500) throw await httpError(response, { write: false });
  if (response.status >= 300 && response.status < 400) throw new ContractError('rejected', `Kairos answered with a redirect (${response.status}): check --url, for example http instead of https`, { httpStatus: response.status });
  try { found = response.status === 200 ? JSON.parse(found) : null; } catch { found = null; }
  if (typeof found?.token_endpoint !== 'string' || typeof found.issuer !== 'string') throw new ContractError('rejected', 'this Kairos server does not offer the login of kairos-mem: it needs Kairos 0.7.0 or later with MEMORY_PUBLIC_URL set, or --url is wrong; the local memory works without it', { httpStatus: response.status });
  const own = canonicalResource(found.issuer);
  if (own !== resource) throw new ContractError('rejected', `this Kairos server says that its address is ${own ?? 'another one'}, not ${resource}: use its address in --url, and in the link of the project`);
  const address = name => {
    if (found[name] === undefined || found[name] === null) return null;
    const url = ownAddress(resource, found[name]);
    if (url) return url;
    throw new ContractError('rejected', `this Kairos server gives an address of another server for its login (${name}): nothing was sent`);
  };
  return { issuer: found.issuer, authorize: address('authorization_endpoint'), token: address('token_endpoint'),
    device: address('device_authorization_endpoint'), revoke: address('revocation_endpoint') };
}

function tokenError({ status, body }) {
  const code = serverCodeOf(body?.error) ?? null;
  if (status === 429 || status >= 500) return new ContractError('transient', `Kairos answered ${status}`, { httpStatus: status, serverCode: code ?? undefined });
  const messages = { invalid_grant: 'the authorization is no longer valid (used, expired or another client): run kairos-mem login again',
    access_denied: 'the consent was declined', expired_token: 'the device code expired: run kairos-mem login --device again',
    invalid_target: 'the server does not accept this resource: check --url', invalid_client: 'the server does not know the kairos-mem client' };
  return new ContractError('rejected', messages[code] ?? `the login was refused (${code ?? status})`, { httpStatus: status, serverCode: code ?? undefined });
}

function store(resource, token, now, requested) {
  const seconds = Number(token.expires_in);
  if (typeof token.access_token !== 'string' || !token.access_token || !Number.isFinite(seconds) || seconds <= 0) {
    throw new ContractError('rejected', 'the token answer of Kairos is not valid');
  }
  const scope = typeof token.scope === 'string' ? scrubSecrets(token.scope) : requested;  // left out, it is the one asked for (RFC 6749 §5.1)
  const expiresAt = iso(now() + Math.min(seconds, MAX_EXPIRES_S) * 1000);
  let previous;
  try { previous = replaceToken({ resource, token: token.access_token, expires_at: expiresAt, scope, client_id: CLIENT_ID, issued_at: iso(now()) }); }
  catch (error) { throw error instanceof ContractError ? error : new ContractError('transient', `cannot store the session (${error?.code ?? 'error'}): check the disk and the permissions of ~/.kairos`); }
  return { token: token.access_token, expiresAt, scope, previous };
}

async function listen(handler) {
  for (const host of ['127.0.0.1', '::1']) {
    const server = createServer(handler);
    try { server.listen(0, host); await once(server, 'listening'); return { server, host }; }
    catch { server.close(); }
  }
  throw new ContractError('transient', 'could not listen on 127.0.0.1 or [::1] for the login callback; use kairos-mem login --device');
}

// Loopback with PKCE (§4).
async function loopback(resource, server, { scope, fetcher, browser, say, timeoutMs, keep }) {
  const state = b64url(randomBytes(32)), { verifier, challenge } = pkce();
  knownSecret(verifier);
  let resolveCode, rejectCode, answered = false, waiting = null, sent = Promise.resolve();
  const result = new Promise((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
  const page = (response, status, text) => {
    sent = new Promise(resolve => { response.on('finish', resolve); response.on('close', resolve); });
    response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' }); response.end(`<!doctype html><meta charset="utf-8"><p>${text}</p>`);
  };
  const { server: listener, host } = await listen((request, response) => {
    let url;
    try { url = new URL(request.url, 'http://localhost'); } catch { return page(response, 400, t('Not found.', 'No encontrado.')); }  // «//»
    if (url.pathname !== CALLBACK_PATH) return page(response, 404, t('Not found.', 'No encontrado.'));
    const params = url.searchParams;
    if (params.get('state') !== state || params.get('iss') !== server.issuer) return page(response, 400, t('Response discarded: it does not belong to this login.', 'Respuesta descartada: no es de este inicio de sesión.'));
    if (answered) return page(response, 400, t('This login already has its answer.', 'Este inicio de sesión ya tiene su respuesta.'));
    if (params.get('error')) { answered = true; page(response, 200, t('Login cancelled. You can close this tab.', 'Inicio de sesión cancelado. Puedes cerrar esta pestaña.')); return rejectCode(tokenError({ status: 400, body: { error: params.get('error') } })); }
    const code = params.get('code');
    if (!code) return page(response, 400, t('The code is missing.', 'Falta el código.'));
    answered = true; waiting = response;  // the page says how it ended, once it is known
    resolveCode(knownSecret(code));
  });
  const redirectUri = `http://${host === '::1' ? '[::1]' : host}:${listener.address().port}${CALLBACK_PATH}`;
  const authorize = new URL(server.authorize);
  for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirectUri, code_challenge: challenge,
    code_challenge_method: 'S256', state, scope, resource })) authorize.searchParams.set(key, value);
  say(t(`Open this address to connect kairos-mem to Kairos (it will try to open your browser):\n${authorize}`, `Abre esta dirección para conectar kairos-mem con Kairos (se intentará abrir el navegador):\n${authorize}`));
  browser(authorize.toString());
  const timer = setTimeout(() => rejectCode(new ContractError('transient', 'the login was not completed in 10 minutes')), timeoutMs);
  try {
    const code = await result;
    const answer = await postForm(fetcher, server.token, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: CLIENT_ID,
      code_verifier: verifier, resource });
    if (answer.status !== 200) throw tokenError(answer);
    const kept = await keep(answer.body);
    page(waiting, 200, t('kairos-mem now has access. You can close this tab.', 'kairos-mem ya tiene acceso. Puedes cerrar esta pestaña.'));
    return kept;
  } catch (error) {
    if (waiting) page(waiting, 400, t('The login could not be completed. The terminal says why.', 'No se pudo completar el inicio de sesión. La terminal dice por qué.'));
    throw error;
  } finally {
    clearTimeout(timer);
    listener.close();
    // A browser can open a connection and ask nothing in it: that one would keep this process alive.
    let limit;
    await Promise.race([sent, new Promise(resolve => { limit = setTimeout(resolve, 1000); })]);
    clearTimeout(limit);
    listener.closeAllConnections();
  }
}

const notOffered = useDevice => new ContractError('rejected', useDevice ? 'this Kairos server does not offer the login with a code: run kairos-mem login without --device' : 'this Kairos server does not offer the login with a browser: run kairos-mem login --device');

// Device flow (§5, RFC 8628).
async function device(resource, server, { scope, fetcher, say, now, sleep, keep }) {
  const start = await postForm(fetcher, server.device, { client_id: CLIENT_ID, scope, resource });
  if (start.status === 404) throw notOffered(true);  // published before it exists
  if (start.status !== 200) throw tokenError(start);
  const { device_code: deviceCode, user_code: userCode } = start.body;
  const uri = ownAddress(resource, start.body.verification_uri), complete = ownAddress(resource, start.body.verification_uri_complete);
  if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || !/^[A-Za-z0-9-]{1,32}$/.test(userCode) || !uri) throw new ContractError('rejected', 'the answer of Kairos for the login with a code is not valid');
  knownSecret(deviceCode);
  const seconds = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
  let interval = seconds(start.body.interval, 5);
  say(t(`On any device, open ${uri} and type the code ${userCode}${complete ? `\n(or open ${complete})` : ''}.\nApprove only a code that you asked for.`,
    `En cualquier dispositivo, abre ${uri} y escribe el código ${userCode}${complete ? `\n(o abre ${complete})` : ''}.\nAprueba solo un código que hayas pedido tú.`));
  const deadline = now() + seconds(start.body.expires_in, 900) * 1000;
  let wait = interval;
  for (;;) {
    if (now() >= deadline) throw new ContractError('rejected', 'the device code expired: run kairos-mem login --device again', { serverCode: 'expired_token' });
    await sleep(Math.min(wait * 1000, deadline - now()));
    wait = interval;
    let answer;
    try { answer = await postForm(fetcher, server.token, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode, client_id: CLIENT_ID }); }
    catch (error) { if (error.code !== 'transient') throw error; answer = null; }
    // A cut or a busy server does not end the login: wait longer and ask again until the code expires (RFC 8628
    // §3.5). At most 30 s, because Kairos keeps the approved token for 60, unless it asks for more.
    if (!answer || answer.status === 429 || answer.status >= 500) { interval = Math.max(interval, Math.min(interval * 2, 30)); wait = Math.max(interval, answer?.retryAfter ?? 0); continue; }
    if (answer.status === 200) return keep(answer.body);
    const code = answer.body?.error;
    if (code === 'authorization_pending') continue;
    if (code === 'slow_down') { wait = interval += 5; continue; }
    throw tokenError(answer);
  }
}

export async function login({ url, projectId = null, scope = 'read write', useDevice = false, env = process.env, fetcher = kairosFetch,
  browser = openBrowser, say = () => {}, now = () => Date.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  const resource = canonicalResource(url);
  if (!resource) throw new ContractError('usage', 'login needs the Kairos url (--url, or a project with kairos-mem setup)');
  if (!['read', 'read write', 'write'].includes(scope)) throw new ContractError('usage', '--scope must be read or write');
  const server = await discover(fetcher, resource);
  if (!(useDevice ? server.device : server.authorize)) throw notOffered(useDevice);
  if (plainHttp(resource)) say(t('Warning: this address is http, so the session and the memory travel without encryption. Use https if the server has it.', 'Aviso: esta dirección es http, así que la sesión y la memoria viajan sin cifrar. Usa https si el servidor lo tiene.'));
  // What cannot be stored is closed in Kairos too: nobody else has that token.
  const keep = async body => {
    knownSecret(body.access_token);
    try { return store(resource, body, now, scope); }
    catch (error) {
      if (typeof body.access_token === 'string' && body.access_token && !await revoke(fetcher, resource, server.revoke, body.access_token)) say(t('Warning: Kairos opened a session that could not be stored nor closed. Revoke it in the Kairos portal.', 'Aviso: Kairos abrió una sesión que no se pudo guardar ni cerrar. Revócala en el portal de Kairos.'));
      throw error;
    }
  };
  // The consent starts with no project ticked (CA-34): say which one to tick.
  if (projectId) say(t(`On the consent page, tick the project “${projectId}”, and the others that you use with this Kairos: this session replaces the previous one.`, `En la página de consentimiento, marca el proyecto «${projectId}», y los demás que uses con este Kairos: esta sesión sustituye a la anterior.`));
  const token = useDevice ? await device(resource, server, { scope, fetcher, say, now, sleep, keep }) : await loopback(resource, server, { scope, fetcher, browser, say, timeoutMs, keep });
  const result = { status: 'logged_in', resource, expires_at: token.expiresAt, scope: token.scope };
  // Before anything else: nobody here has the previous token any more.
  if (token.previous) {
    result.previous_revoked = await revoke(fetcher, resource, server.revoke, token.previous);
    if (!result.previous_revoked) say(t('Warning: the new session is ready, but the previous one could not be closed in Kairos. Revoke it in the Kairos portal.', 'Aviso: la sesión nueva está lista, pero la anterior no se pudo cerrar en Kairos. Revócala en el portal de Kairos.'));
  }
  try {
    const { account } = await fetchAuthMe({ resource, token: token.token }, { env, fetcher });
    if (account) {
      // With a code, another person can approve it with their account, and the memory would go there.
      result.account = account;
      say(t(`Logged in as ${account}.`, `Sesión iniciada como ${account}.`));
    }
    if (projectId) {
      const fields = serverFields(readCache(resource, env), projectId);
      result.project = { project_id: projectId, permissions: fields.permissions };
      if (!fields.permissions?.length) say(t(`Warning: the token does not reach the project “${projectId}”. Run kairos-mem login again and tick it on the consent page.`, `Aviso: el token no llega al proyecto «${projectId}». Vuelve a ejecutar kairos-mem login y márcalo en el consentimiento.`));
    }
  } catch { result.auth_me = 'unavailable'; }
  return result;
}

// RFC 7009: 200 even for an unknown token. Never throws. kairos-mem has one token on each computer (contract
// §7), so a login revokes the one that it replaces, once the new one is stored.
async function revoke(fetcher, resource, endpoint, token) {
  const started = Date.now();
  const once = async () => (await postForm(fetcher, endpoint ?? `${resource}/oauth/revoke`, { token, client_id: CLIENT_ID })).status === 200;
  try { return await once(); }
  catch {
    // Waiting for the store can outlast the open connection: the first request finds it closed. A server that
    // does not answer is not asked twice.
    if (Date.now() - started > 2000) return false;
    try { return await once(); } catch { return false; }
  }
}

// Revokes at the server, then removes the local token.
export async function logout({ url, env = process.env, fetcher = kairosFetch } = {}) {
  const resource = canonicalResource(url);
  if (!resource) throw new ContractError('usage', 'logout needs the Kairos url (--url, or a project with kairos-mem setup)');
  let stored = null;
  try {
    stored = readStored(resource, { checkPermissions: false });
    let revoked = false;
    if (stored) {
      let endpoint = null;
      try { endpoint = (await discover(fetcher, resource, { timeoutMs: 5000 })).revoke; }
      catch { /* the token is deleted here whatever happens: try to revoke it at the usual address */ }
      revoked = await revoke(fetcher, resource, endpoint, stored.token);
    }
    return { status: 'logged_out', resource, revoked, had_session: Boolean(stored) };
  } finally {
    removeToken(resource, stored?.token);
    clearTeamOf(resource, env);  // after the token: a sync that is running looks for it before it writes
  }
}
