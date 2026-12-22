// The project binding: .kairos/project.json at the project root, with no secrets and safe to
// commit: {schema: 1, url, project_id, capture, context} (plan-extraccion.md, section 4).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { canonicalResource } from './paths.mjs';
import { ContractError } from './errors.mjs';

export const PROJECT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CAPTURE = new Set(['off', 'summary', 'full']);
const CONTEXT = new Set(['off', 'auto']);

// Returns null when the root has no binding; throws `usage` when it has a broken one, because
// guessing what a broken binding meant could send data to the wrong project.
export function readBinding(root = process.cwd()) {
  const file = join(resolve(root), '.kairos', 'project.json');
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw new ContractError('usage', `cannot read the project binding .kairos/project.json (${error.code})`);
  }
  let data;
  // PowerShell 5.1 writes a BOM.
  try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { throw new ContractError('usage', 'the project binding .kairos/project.json is not valid JSON'); }
  // A file with only settings (capture, context, journal) and no url nor project_id is a
  // project that uses the local memory without a Kairos binding.
  if (data && data.schema === 1 && data.url === undefined && data.project_id === undefined) return null;
  const resource = canonicalResource(data?.url);
  if (!data || data.schema !== 1 || !resource || typeof data.project_id !== 'string' || !PROJECT_ID.test(data.project_id)) {
    throw new ContractError('usage', 'the project binding .kairos/project.json is invalid: it needs schema 1, url and project_id');
  }
  const capture = CAPTURE.has(data.capture) ? data.capture : 'off';
  const context = CONTEXT.has(data.context) ? data.context : 'off';
  return { file, url: resource, resource, project_id: data.project_id, capture, context };
}
