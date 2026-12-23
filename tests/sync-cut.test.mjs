// An upload that was cut, then exported and imported on another computer. In its own file: it makes
// many passes, and the connections of the other sync tests would expire meanwhile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observationReply } from './helpers/fake-kairos.mjs';
import { openStore } from '../lib/store.mjs';
import { pendingEntries, syncPass } from '../lib/memory/sync.mjs';

const home = mkdtempSync(join(tmpdir(), 'kairos-mem-sync-cut-')), repo = join(home, 'repo');
mkdirSync(join(repo, '.git'), { recursive: true }); mkdirSync(join(repo, '.kairos'));
writeFileSync(join(repo, '.kairos', 'project.json'), JSON.stringify({ schema: 1, url: 'https://k.example.com', project_id: 'my-project' }));

test('an entry whose upload was cut syncs after an import, without conflicts, in every case', async () => {
  // Kairos: idempotent by event_id, one version after another, with or without observation states.
  const fake = states => {
    const events = new Map(), items = new Map();
    return { cut: null, items, projectId: 'my-project', observationState: states, requiresStateCheck: states, readGrantedAt: new Date().toISOString(), scrub: value => value,
      async callTool(name, args) {
        if (name === 'event_status') return { structuredContent: events.has(args.event_id) ? { receipt: { status: 'accepted' } } : { found: false } };
        if (name === 'get_observations') return observationReply(args, id => items.has(id) ? { state: 'live', version: items.get(id).version, validation_status: items.get(id).payload.validation_status, superseded_by: null } : null).result;
        const { event } = args, duplicate = events.has(event.event_id), cut = () => { throw Object.assign(new Error('cut'), { code: 'uncertain' }); };
        if (this.cut === 'before') cut();
        if (!duplicate) {
          if (event.version !== (items.get(event.item_id)?.version ?? 0) + 1) return { isError: true, content: [{ type: 'text', text: 'version conflict' }] };
          events.set(event.event_id, event); items.set(event.item_id, event);
        }
        if (this.cut === 'after') cut();
        return { structuredContent: { receipt: { status: duplicate ? 'duplicate' : 'accepted' } } };
      } };
  };
  let count = 0;
  for (const states of [false, true]) for (const first of [true, false]) for (const cut of ['before', 'after']) for (const edited of [false, true]) {
    const label = JSON.stringify({ states, first, cut, edited }), remote = fake(states), id = `cut-${count++}`;
    const mine = openStore(repo, { env: { LOCALAPPDATA: join(home, `a-${id}`), XDG_STATE_HOME: join(home, `a-${id}`) } });
    const put = body => mine.put({ kind: 'note', title: 't', body, source: { plugin: 'q', id } }).entry;
    const entry = put('one');
    if (!first) { await syncPass(mine, remote, {}); put('two'); }
    remote.cut = cut; await syncPass(mine, remote, {}); remote.cut = null;
    assert.equal(mine.get(entry.id).sync.state, 'uncertain', label);
    if (edited) put('final');
    const other = openStore(repo, { env: { LOCALAPPDATA: join(home, `b-${id}`), XDG_STATE_HOME: join(home, `b-${id}`) } });
    other.adopt([mine.get(entry.id)], { keepSync: true });
    for (let pass = 0; pass < 4; pass++) await syncPass(other, remote, {});
    const { sync } = other.get(entry.id);
    assert.deepEqual([[...remote.items.values()].map(event => event.payload.content), sync.state, sync.conflict, pendingEntries(other).length],
      [[mine.get(entry.id).body], 'synced', undefined, 0], label);
  }
});
