// Called only by test_chain_limits.py with its private outbox and loopback facade.
import assert from 'node:assert/strict';
import path from 'node:path';
import { Dispatcher, MemoryConnection } from '../lib/dispatcher.mjs';
import { MCPTransport } from '../lib/mcp.mjs';
import { digest } from '../lib/capture.mjs';
import { Outbox } from '../lib/outbox.mjs';

const [code, seconds] = process.argv.slice(2);
const { KAIROS_CHAIN_BASE: root, KAIROS_CHAIN_PROJECT: project_id, KAIROS_CHAIN_URL: url } = process.env;
assert.ok(path.isAbsolute(root) && path.basename(root).startsWith('kairos-chain-limits-'));
const config = { root, project_id, url, key_file: path.join(root, 'fixture.key'), capture: 'summary' };
const state = path.join(root, 'outbox'), binding = digest({ root });
const options = { now: () => now, connection: new MemoryConnection(config, { transport: new MCPTransport(url, config.key_file) }) };
let now = 0, queue = new Outbox(state, binding), dispatcher = new Dispatcher(config, queue, options);
async function advance(ms) {
  const response = await fetch(url + '/_fixture/advance', { method: 'POST', body: JSON.stringify(ms) });
  assert.equal(response.status, 204);
  now += ms;
}

try {
  const { event_id } = await dispatcher.capture('codex', {
    cwd: root, session_id: 'chain-limit-run', hook_event_name: 'PostToolUse', tool_name: 'Bash',
    tool_use_id: 'chain-limit-tool', tool_input: { command: 'echo fixture' }, tool_response: { output: 'synthetic result' },
  });
  await dispatcher.tick();
  const [saved] = queue.pending();
  assert.equal(saved.phase, 'unknown');
  assert.equal(saved.attempts, 0);
  assert.equal(saved.failures ?? 0, 0);
  assert.equal(saved.next_attempt_at, Number(seconds) * 1000);
  queue.close();
  queue = new Outbox(state, binding);
  dispatcher = new Dispatcher(config, queue, options);
  assert.equal(dispatcher.status().error_code, code);
  const sequence = dispatcher.status().sequence;
  await advance(Number(seconds) * 1000 - 1);
  await dispatcher.tick();
  assert.equal(dispatcher.status().sequence, sequence);
  // The token bucket needs three tokens for policy, reconciliation and the write.
  await advance(code === 'rate_limited' ? 2001 : 1);
  await dispatcher.tick();
  assert.equal(queue.status().phases.accepted, 1);
  assert.equal(queue.pending()[0].receipt.event_id, event_id);
  assert.equal(queue.pending()[0].attempts, 1);
  console.log(JSON.stringify(event_id));
} finally {
  queue.close();
}
