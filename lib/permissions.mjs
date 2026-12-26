// What each MCP tool requires, from Kairos's docs/contracts/mcp-tool-permissions.json (vendored,
// vendor/kairos/SOURCE.json), and the decision between exit 6 and exit 7 on a 403 (Kairos OAuth
// clients contract, 4061f89): the token's key.scopes first, then the project's permissions.
import { readFileSync } from 'node:fs';

const MAP = JSON.parse(readFileSync(new URL('../vendor/kairos/mcp-tool-permissions.json', import.meta.url), 'utf8'));
const WRITE_TOOLS = new Set(JSON.parse(readFileSync(new URL('../vendor/kairos/mcp-write-tools.json', import.meta.url), 'utf8')));

// The permissions each OAuth scope maps to (Kairos OAuth clients contract, section 7).
const BY_SCOPE = { read: ['read'], write: ['write', 'publish', 'validate'] };

// What the tool always requires. Conditional permissions depend on the arguments and are left
// to the server; an unknown tool falls back to read, or write for a write tool.
export function requiredFor(tool) {
  const entry = MAP.tools?.[tool];
  if (entry && Array.isArray(entry.requires)) return entry.requires;
  return WRITE_TOOLS.has(tool) ? ['write'] : ['read'];
}

export const satisfied = (required, granted) => granted.includes('admin') || required.every(permission => granted.includes(permission));

// Before sending: the OAuth scopes of the token (read, write) cover what the tool requires.
export const coveredByOAuthScopes = (required, scopes) => satisfied(required, scopes.flatMap(scope => BY_SCOPE[scope] ?? []));

// After a 403: with the token's key.scopes from /v1/auth/me, a missing permission there is exit 6
// (a new login with write fixes it); otherwise the project took it away, exit 7. Never the body.
export function forbiddenCode(tool, keyScopes) {
  if (!Array.isArray(keyScopes)) return 'rejected';
  return satisfied(requiredFor(tool), keyScopes) ? 'rejected' : 'insufficient_scope';
}
