// The REST routes of Kairos that kairos-mem calls apart from the MCP and /v1/auth/me.
import { ContractError } from './errors.mjs';
import { httpError, networkError, readBody } from './http.mjs';

// Only for a body that Kairos knows again by its event_id: after a cut it is sent as it was.
export async function postJson(credential, path, body, { fetcher = globalThis.fetch, timeoutMs = 5000 } = {}) {
  let response;
  try {
    response = await fetcher(`${credential.resource}${path}`, { method: 'POST', redirect: 'manual', body: JSON.stringify(body),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${credential.token}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) { throw networkError(error, { sent: true, write: true }); }
  if (response.status !== 200) throw await httpError(response, { write: true });
  try { return JSON.parse(await readBody(response, 65536)); }
  catch { throw new ContractError('uncertain', 'Kairos answered with something that is not JSON', { httpStatus: 200 }); }
}
