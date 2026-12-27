// HTTP to Kairos and the mapping of every failure to a typed error of the CLI contract v1
// (contracts/cli/v1/README.md, «Errores»). The rule that decides most cases: a write whose body
// may have left this machine is `uncertain`, never `transient`, because retrying it blindly
// could store it twice and dropping it could lose it.
import { ContractError } from './errors.mjs';

export const MAX_REQUEST = 262144;
export const MAX_RESPONSE = 2 * 1024 * 1024;
export const MAX_RETRY_AFTER = 3600;

// Errors raised before any byte of the request can have reached the server.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL',
  'ERR_INVALID_URL', 'UND_ERR_INVALID_ARG', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID']);

const causeCode = error => error?.cause?.code ?? error?.code;
const isTimeout = error => error?.name === 'TimeoutError' || error?.name === 'AbortError' || causeCode(error) === 'UND_ERR_HEADERS_TIMEOUT';

export function networkError(error, { sent, write }) {
  if (error instanceof ContractError) return error;  // the address was refused before connecting (connect.mjs)
  const notSent = NOT_SENT.has(causeCode(error));
  if (write && sent && !notSent) {
    return new ContractError('uncertain', isTimeout(error)
      ? 'The write was sent but no answer arrived in time: reconcile with event_status before retrying'
      : 'The connection broke after the write was sent: reconcile with event_status before retrying');
  }
  return new ContractError('transient', isTimeout(error) ? 'Kairos did not answer in time' : 'Kairos could not be reached');
}

export async function readBody(response, maximum) {
  if (!response.body) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) {
      await response.body.cancel?.().catch(() => {});
      throw Object.assign(new Error('response too large'), { tooLarge: true });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function retryAfter(response, body) {
  const header = response.headers.get('retry-after');
  let seconds = header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : undefined;
  if (seconds === undefined && Number.isFinite(body?.error?.retry_after)) seconds = body.error.retry_after;
  if (seconds === undefined && Number.isFinite(body?.retry_after)) seconds = body.retry_after;
  return seconds === undefined ? undefined : Math.min(MAX_RETRY_AFTER, Math.max(0, seconds));
}

// A non-2xx answer. `write` says whether the request was a write whose body was sent.
export async function httpError(response, { write }) {
  const status = response.status;
  let body = null;
  try { body = JSON.parse(await readBody(response, 16384)); } catch { /* the status decides */ }
  const serverCode = typeof body?.error?.code === 'string' ? body.error.code
    : typeof body?.error === 'string' ? body.error : undefined;
  const authenticate = response.headers.get('www-authenticate') || '';
  const extra = { httpStatus: status, serverCode };
  if (status === 401) return new ContractError('expired', 'Kairos refused the token (expired, revoked or for another instance): run kairos-mem login', extra);
  if (status === 403 && /error="?insufficient_scope/.test(authenticate)) {
    return new ContractError('insufficient_scope', 'The token lacks the scope this operation needs: run kairos-mem login --scope write', extra);
  }
  if (status === 429 || status === 503) {
    return new ContractError('transient', status === 429 ? 'Rate limited by the server' : 'Kairos is unavailable', { ...extra, retryAfter: retryAfter(response, body) });
  }
  if (status >= 500) {
    return write
      ? new ContractError('uncertain', `The write was sent and Kairos answered ${status}: reconcile with event_status before retrying`, extra)
      : new ContractError('transient', `Kairos answered ${status}`, extra);
  }
  if (status >= 300 && status < 400) return new ContractError('rejected', `Kairos answered with a redirect (${status}); check the url of the binding`, extra);
  const reason = status === 403 ? 'the token may not do this in that project'
    : status === 404 ? 'not found, or the token no longer reaches that project' : 'the server refused the request';
  return new ContractError('rejected', `Kairos answered ${status}: ${reason}`, extra);
}
