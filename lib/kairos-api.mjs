// The REST routes of Kairos that kairos-mem calls apart from the MCP and /v1/auth/me.
import { ContractError } from './errors.mjs';
import { kairosFetch } from './net.mjs';
import { MAX_RESPONSE, httpError, networkError, readBody } from './http.mjs';

export async function getJson(credential, path, { fetcher = kairosFetch, timeoutMs = 5000 } = {}) {
  let response;
  try {
    response = await fetcher(`${credential.resource}${path}`, { method: 'GET', redirect: 'manual',
      headers: { Accept: 'application/json', Authorization: `Bearer ${credential.token}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) { throw networkError(error, { sent: false, write: false }); }
  if (response.status !== 200) throw await httpError(response, { write: false });
  try { return JSON.parse(await readBody(response, MAX_RESPONSE)); }
  catch (error) { throw Object.assign(new ContractError('transient', 'Kairos answered with something that cannot be read', { httpStatus: 200 }), { tooLarge: error.tooLarge === true }); }
}

// Only for a body that can be sent again as it was after a cut: Kairos knows it by its event_id, or repeating it changes nothing.
export async function postJson(credential, path, body, { fetcher = kairosFetch, timeoutMs = 5000 } = {}) {
  let response;
  try {
    response = await fetcher(`${credential.resource}${path}`, { method: 'POST', redirect: 'manual', body: JSON.stringify(body),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${credential.token}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) { throw networkError(error, { sent: true, write: true }); }
  if (response.status !== 200) throw await httpError(response, { write: true });
  try { return JSON.parse(await readBody(response, 65536)); }
  catch { throw new ContractError('uncertain', 'Kairos answered with something that is not JSON', { httpStatus: 200 }); }
}
