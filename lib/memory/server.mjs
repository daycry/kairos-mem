// The way from the local memory to Kairos, when there is one: the project binding and a valid
// session. Returns null without a binding or without a session, so local memory keeps working.
import { REDACTED } from '../redact.mjs';
import { readBinding } from '../binding.mjs';
import { credentialFor, isExpired } from '../tokens.mjs';
import { kairosFetch } from '../net.mjs';
import { MCPClient } from '../mcp.mjs';
import { getJson, postJson } from '../kairos-api.mjs';
import { canReadProject, fetchAuthMe, mayInProject, readCache, serverFields } from '../authme.mjs';
import { coveredByOAuthScopes, requiredFor } from '../permissions.mjs';
import { ContractError } from '../errors.mjs';
import { scrubMessage, scrubValue } from '../secrets.mjs';

export function serverFor(root, { env = process.env, fetcher = kairosFetch, timeoutMs = 5000 } = {}) {
  let binding, credential;
  try { binding = readBinding(root); } catch { return null; }
  if (!binding) return null;
  try { credential = credentialFor(binding.resource, env); } catch { return null; }
  if (!credential || isExpired(credential)) return null;
  const cache = readCache(binding.resource, env);
  const canRead = canReadProject(cache, binding.project_id);
  const requiresStateCheck = cache?.answer?.features?.observation_state === true;
  // One MCP session for all the calls of a pass: opening it costs two requests more.
  let open = null, worked = false;
  async function callTool(name, args) {
    const deadline = Date.now() + timeoutMs;
    if (open) open.deadline = deadline;
    else {
      const client = new MCPClient(credential, { fetcher, deadline });
      await client.initialize();
      open = client;
    }
    try {
      const result = scrubValue(await open.callTool(name, args), [credential.token], REDACTED);  // some of it is stored
      worked = true;
      return result;
    } catch (error) {
      // 404 is also how a server says that it no longer knows a session that worked: it did nothing with the call.
      const lost = worked && Boolean(open.session) && error.httpStatus === 404;
      if (lost || error.code !== 'rejected') { open = null; worked = false; }
      if (lost) return callTool(name, args);
      throw error;
    }
  }
  // What the scopes of the login already say, without asking: a refusal, or null.
  function outOfScope(tool) {
    const required = requiredFor(tool);
    if (!credential.scopes?.length || coveredByOAuthScopes(required, credential.scopes)) return null;
    return new ContractError('insufficient_scope', `the session with Kairos has no ${required.join(' and ')} permission: run kairos-mem login`);
  }
  // Why this session can upload nothing to the project, or null: asked after a refusal, because Kairos then
  // answers the same as for one bad entry. What Kairos says now decides, never the copy kept here. If it cannot
  // say it now, that failure is the reason: nothing is given up until it is known.
  async function cannotWrite() {
    let answer;
    try { answer = await fetchAuthMe(credential, { env, fetcher, timeoutMs }); } catch (error) { return error.code === 'rejected' ? null : error; }  // rejected: a Kairos without this address
    const { permissions, kind } = serverFields(answer, binding.project_id);
    if (mayInProject(answer, binding.project_id, 'write') || (kind !== 'oauth' && !Object.keys(answer.answer.projects).length)) return null;  // an old Kairos lists no projects
    return new ContractError('insufficient_scope', permissions.length
      ? `there is no write permission in the project ${binding.project_id}: run kairos-mem login, or ask for the permission`
      : `the session does not reach the project ${binding.project_id}: run kairos-mem login and tick it on the consent page`);
  }
  // Whether Kairos takes the counts of use, by its last answer; `ask` reads it again.
  const support = known => ({ takes: known?.answer?.features?.usage === true && canReadProject(known, binding.project_id), checked_at: known?.checked_at ?? null });
  const takesUsage = Object.assign(() => support(cache), {
    ask: async () => { try { return support(await fetchAuthMe(credential, { env, fetcher, timeoutMs })); } catch { return support(null); } } });
  return {
    outOfScope, cannotWrite, takesUsage,
    sendUsage: body => postJson(credential, `/v1/projects/${encodeURIComponent(binding.project_id)}/usage`, body, { fetcher, timeoutMs }),
    // A page of the validated memories of the project, the newest first (Kairos 0.7.0).
    validated: ({ limit, cursor, timeoutMs: left = timeoutMs }) => getJson(credential, `/v1/notes?${new URLSearchParams({ project_id: binding.project_id, validation_status: 'validated', order: 'recent',
      limit: String(limit), ...(cursor ? { cursor } : {}) })}`, { fetcher, timeoutMs: Math.min(left, timeoutMs) }),
    projectId: binding.project_id,
    observationState: requiresStateCheck && canRead,
    requiresStateCheck,
    readGrantedAt: canRead ? cache.checked_at : null,
    scrub: text => text === undefined || text === null ? text : scrubMessage(text, [credential.token], REDACTED),
    scrubValue: value => scrubValue(value, [credential.token]),
    callTool,
  };
}
