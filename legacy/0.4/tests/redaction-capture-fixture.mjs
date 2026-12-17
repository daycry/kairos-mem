import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, normalizeHook } from '../lib/capture.mjs';
import { Dispatcher } from '../lib/dispatcher.mjs';
import { Outbox } from '../lib/outbox.mjs';

const contract = new URL('../../../vendor/kairos/redaction-cases.json', import.meta.url);
const ids = ['secret-key', 'db-pass', 'sk-live', 'glpat', 'hf', 'curl-short-user', 'mp'];
const cases = JSON.parse(fs.readFileSync(contract, 'utf8')).cases;

export async function redactionCaptures(project) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kairos-redaction-'));
  let queue;
  try {
    const directory = path.join(root, 'outbox'), config = { root, project_id: project, capture: 'summary' };
    const sent = new Map(), receipts = new Map();
    queue = new Outbox(directory, digest({ root }), { now: () => '2026-12-10T10:00:00.000Z' });
    const connection = { async tool(name, args) {
      if (name === 'capture_policy') return { project_id: project, capture_allowed: true, capture_mode: 'summary' };
      if (name === 'event_status') {
        const receipt = receipts.get(args.event_id);
        return receipt ? { found: true, receipt, jobs: [], complete: true }
          : { found: false, project_id: project, event_id: args.event_id };
      }
      assert.equal(name, 'remember');
      const { event } = args;
      sent.set(event.event_id, event);
      const receipt = { event_id: event.event_id, item_id: event.item_id, version: 1, status: 'accepted', jobs: [],
        capture_hash: event.capture.fingerprint };
      receipts.set(event.event_id, receipt);
      return receipt;
    } };
    let now = Date.parse('2026-12-10T10:00:00.000Z');
    const dispatcher = new Dispatcher(config, queue, { connection, now: () => now });
    const rows = [];
    for (const id of ids) {
      const fixture = cases.find(value => value.id === id);
      assert.ok(fixture.must_remove.length, id);
      const input = { cwd: root, session_id: 'privacy-fixture', hook_event_name: 'Stop', event_id: id,
        summary: fixture.input };
      const spec = normalizeHook('claude', input, { root, project, mode: 'summary' });
      assert.equal(spec.redacted, true, id);
      assert.equal(JSON.parse(spec.event.payload.content).summary, fixture.expect, id);
      const receipt = await dispatcher.capture('claude', input);
      assert.equal(receipt.status, 'pending', id);
      const disk = fs.readFileSync(queue.sourcePath(spec.key), 'utf8');
      assert.deepEqual(JSON.parse(disk).payload, spec.event.payload, id);
      for (const secret of fixture.must_remove) {
        assert.ok(!disk.includes(secret), id);
      }
      rows.push({ id, eventId: spec.event.event_id });
    }
    const journal = fs.readFileSync(path.join(directory, 'queue.jsonl'), 'utf8');
    assert.equal(journal.match(/"redacted":true/g)?.length, ids.length);
    for (const id of ids) {
      for (const secret of cases.find(value => value.id === id).must_remove) {
        assert.ok(!journal.includes(secret), id);
      }
    }
    for (let attempt = 0; sent.size < ids.length && attempt < ids.length; attempt++) {
      await dispatcher.tick();
      now += 3000;
    }
    return rows.map(({ id, eventId }) => {
      assert.ok(sent.has(eventId), id);
      const event = sent.get(eventId);
      const fixture = cases.find(value => value.id === id);
      assert.equal(JSON.parse(event.payload.content).summary, fixture.expect, id);
      for (const secret of fixture.must_remove) {
        assert.ok(!JSON.stringify(event).includes(secret), id);
      }
      return { id, event };
    });
  } finally {
    queue?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(await redactionCaptures(process.argv[2])));
}
