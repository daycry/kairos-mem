// The way from the local memory to Kairos, when there is one: the project binding and a valid
// session. Returns null without a binding or without a session, so local memory keeps working.
import { REDACTED } from '../redact.mjs';
import { readBinding } from '../binding.mjs';
import { credentialFor, isExpired } from '../tokens.mjs';
import { MCPClient } from '../mcp.mjs';
import { canReadProject, readCache } from '../authme.mjs';

export function serverFor(root, { env = process.env, fetcher = globalThis.fetch, timeoutMs = 5000 } = {}) {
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
      const result = await open.callTool(name, args);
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
  return {
    projectId: binding.project_id,
    observationState: requiresStateCheck && canRead,
    requiresStateCheck,
    readGrantedAt: canRead ? cache.checked_at : null,
    scrub: text => text?.replaceAll(credential.token, REDACTED),
    callTool,
  };
}
