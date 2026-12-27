// An upload that was cut, then exported and imported on another computer. In its own file: it makes
// many passes, and the connections of the other sync tests would expire meanwhile.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observationReply } from './helpers/fake-kairos.mjs';
import { eventIds, openStore } from '../lib/store.mjs';
import { forget, validate } from '../lib/memory/curation.mjs';
import { exportText, importFile } from '../lib/memory/transfer.mjs';
import { eventOf, pendingEntries, retryRejected, syncPass, syncStatus, tombstoneStatus } from '../lib/memory/sync.mjs';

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

describe('what a version up to 1.10.0 left when it sent a validated entry without evidence', () => {
  // Kairos in the order of its checks: the permission, the evidence and the version.
  const fake = () => {
    const events = new Map(), items = new Map(), calls = [];
    return { events, items, calls, refuses: null, cut: false, projectId: 'my-project', observationState: true, requiresStateCheck: true, readGrantedAt: new Date().toISOString(), scrub: value => value,
      portal(id, changes) { const event = items.get(id); items.set(id, { ...event, version: event.version + 1, payload: { ...event.payload, ...changes } }); },
      async callTool(name, args) {
        if (name === 'event_status') return { structuredContent: { found: false } };
        if (name === 'get_observations') return observationReply(args, id => items.has(id) ? { state: 'live', version: items.get(id).version, validation_status: items.get(id).payload.validation_status, superseded_by: null } : null,
          { items: args.ids.filter(id => items.has(id)).map(id => ({ id, title: items.get(id).payload.title, content: items.get(id).payload.content })) }).result;
        const { event } = args, { payload } = event, refuse = code => ({ isError: true, _meta: { 'kairos/code': code }, content: [{ type: 'text', text: code }] });
        if (this.cut) throw Object.assign(new Error('cut'), { code: 'uncertain' });
        calls.push(event);
        if (payload.validation_status === 'validated' && this.refuses) return refuse(this.refuses);
        if (payload.validation_status === 'validated' && !payload.evidence?.length) return refuse('evidence_required');
        if (events.has(event.event_id) || event.version !== (items.get(event.item_id)?.version ?? 0) + 1) return refuse('conflict');
        events.set(event.event_id, event); items.set(event.item_id, event);
        return { structuredContent: { receipt: { status: 'accepted' } } };
      } };
  };
  let count = 0;
  // An entry, in Kairos at version 1 or not, that was validated here and whose upload failed as `left` says.
  const start = async ({ first, session, left }) => {
    const id = `old-${count++}`, store = openStore(repo, { env: { LOCALAPPDATA: join(home, id), XDG_STATE_HOME: join(home, id) } }), kairos = fake();
    const { entry } = store.put({ kind: 'note', title: 't', body: 'text', source: { plugin: 'q', id }, ...(session ? { kind: 'session', session_id: id, data: { journal: { fecha: '2026-12-01', runtime: 'claude', decisiones: ['x'] } } } : {}) });
    if (!first) await syncPass(store, kairos);
    validate(store, entry.id);
    const now = store.get(entry.id), before = now.sync, version = first ? 1 : 2, { key, event } = eventOf(now, { projectId: 'my-project', version });
    delete event.payload.evidence;
    const cut = { state: 'uncertain', key, event, item_id: event.item_id, version: before.version, hash: now.hash, validation: 'validated' };
    const refused = { state: 'rejected', http_status: null, reason: 'Validation requires evidence', server_code: 'evidence_required', rejected_at: now.updated_at };
    store.patch(entry.id, { sync: { refused: { ...before, ...refused }, cut, 'cut and refused': { ...cut, event: eventIds(event), ...refused },
      // The check after the refusal undid the validation: it took the one in Kairos for a change made there.
      'cut, refused and undone': { ...cut, event: eventIds(event), ...refused, validation: 'observed' },
      'cut, imported and refused': { ...cut, event: undefined, unsure: true, ...refused },
      'refused by a Kairos without codes': { ...before, ...refused, server_code: 'tool_error', reason: 'Error executing tool remember: Validation requires evidence' },
    }[left], ...(left === 'cut, refused and undone' ? { validation_status: 'observed' } : {}) });
    const passes = async (n = 3) => { const sent = []; for (let i = 0; i < n; i++) sent.push((await syncPass(store, kairos)).sent); return sent; };
    return { store, kairos, id: entry.id, item: event.item_id, passes, get: () => store.get(entry.id) };
  };

  const all = ['refused', 'cut', 'cut and refused', 'refused by a Kairos without codes'];
  for (const [first, cases] of [[true, all], [false, [...all, 'cut, refused and undone', 'cut, imported and refused']]]) for (const left of cases) {
    test(`it goes up once, with its evidence: ${left}, ${first ? 'never uploaded' : 'already in Kairos'}`, async () => {
      const { store, kairos, item, passes, get } = await start({ first, left }), { rejected, pending, unknown } = syncStatus(store);
      assert.deepEqual({ rejected, pending, unknown }, { rejected: 0, pending: 1, unknown: 0 }, 'it waits for the next sync, not for the user');
      assert.deepEqual(await passes(), [1, 0, 0]);
      const { version, payload } = kairos.items.get(item);
      assert.deepEqual([version, payload.validation_status, payload.evidence], [first ? 1 : 2, 'validated', ['Marked as validated in kairos-mem']]);
      assert.deepEqual([get().validation_status, get().sync.state, get().sync.reason, pendingEntries(store).length], ['validated', 'synced', undefined, 0]);
    });
  }

  test('nothing goes up if the user takes the validation back, also if someone validates it in the portal then', async () => {
    for (const portal of [true, false]) {
      const { store, kairos, id, item, passes, get } = await start({ left: 'refused' });
      validate(store, id, 'observed');
      if (portal) kairos.portal(item, { validation_status: 'validated', evidence: ['Checked by a person'] });
      const uploads = kairos.calls.length;
      await passes();
      assert.deepEqual([kairos.calls.length - uploads, get().sync.state, get().validation_status, kairos.items.get(item).version], [0, 'synced', portal ? 'validated' : 'observed', portal ? 2 : 1]);
    }
  });

  test('one that changed in Kairos after the cut is for the user to decide, and keeps its text', async () => {
    const { kairos, item, passes, get } = await start({ left: 'cut' });
    kairos.portal(item, { content: 'of another person' });
    await passes();
    assert.ok(get().sync.conflict);
    assert.deepEqual([get().body, get().validation_status, kairos.items.get(item).payload.content], ['text', 'validated', 'of another person']);
  });

  test('the text that the user chose over the one in Kairos goes up, and the one that Kairos has now is not lost', async () => {
    const { store, kairos, id, item, passes, get } = await start({ left: 'refused' });
    kairos.portal(item, { content: 'of another person', validation_status: 'validated', evidence: ['Checked by a person'] });
    // keep-local left the validation of Kairos in `sync`, so nothing looks changed.
    store.patch(id, { sync: { ...get().sync, version: 2, validation: 'validated', remote_state: 'live', remote_deleted: false, remote_superseded_by: null } });
    assert.deepEqual(await passes(), [1, 0, 0]);
    assert.deepEqual([kairos.items.get(item).version, kairos.items.get(item).payload.content], [3, 'text']);

    const other = await start({ left: 'refused' });  // cleaned, the validation taken back, and then changed there
    validate(other.store, other.id, 'observed');
    other.store.patch(other.id, { sync: { ...other.get().sync, hash: 'before', scrubbed: other.get().hash } });
    other.kairos.portal(other.item, { content: 'of another person' });
    assert.deepEqual(await other.passes(), [0, 0, 0]);
    assert.deepEqual([other.kairos.items.get(other.item).payload.content, other.get().sync.state], ['of another person', 'synced']);
  });

  test('cut and then refused with this version: what was there before the upload counts again', async () => {
    const refusedAfterCut = async ({ kairos, passes }) => { Object.assign(kairos, { cut: true, refuses: 'forbidden' }); await passes(1); kairos.cut = false; await passes(1); };
    // The filter cleaned it and the user validated it: it is not one that only the filter changed.
    const cleaned = await start({ left: 'refused' });
    cleaned.store.patch(cleaned.id, { sync: { ...cleaned.get().sync, hash: 'before', scrubbed: cleaned.get().hash } });
    await refusedAfterCut(cleaned);
    assert.deepEqual([cleaned.get().sync.state, cleaned.get().validation_status, syncStatus(cleaned.store).rejected], ['rejected', 'validated', 1]);
    cleaned.kairos.refuses = null;
    assert.equal(retryRejected(cleaned.store), 1);
    assert.deepEqual(await cleaned.passes(), [1, 0, 0]);
    assert.deepEqual(cleaned.kairos.calls.at(-1).payload.evidence, ['Marked as validated in kairos-mem']);

    // The user chose this text, and someone changed the one in Kairos later.
    const chosen = await start({ left: 'refused' });
    chosen.kairos.portal(chosen.item, { content: 'of another person', validation_status: 'validated' });
    chosen.store.patch(chosen.id, { sync: { ...chosen.get().sync, version: 2, validation: 'validated', remote_state: 'live', remote_deleted: false, remote_superseded_by: null } });
    await refusedAfterCut(chosen);
    chosen.kairos.portal(chosen.item, { content: 'newer' });
    await chosen.passes(1);
    chosen.kairos.refuses = null;
    retryRejected(chosen.store);
    await chosen.passes();
    assert.ok(chosen.get().sync.conflict);
    assert.equal(chosen.kairos.items.get(chosen.item).payload.content, 'newer');
  });

  test('a validation that the user took back is not given again, and a retry does not send over the text in Kairos', async () => {
    const undone = await start({ left: 'cut, refused and undone' });
    undone.store.patch(undone.id, { sync: { ...undone.get().sync, rejected_at: '2026-12-01T10:00:00Z' } });
    validate(undone.store, undone.id, 'observed');
    await undone.passes();
    assert.deepEqual([undone.get().validation_status, undone.kairos.items.get(undone.item).payload.validation_status], ['observed', 'observed']);

    const { store, kairos, id, item, passes, get } = await start({ left: 'refused' });
    kairos.refuses = 'forbidden';
    await passes(1);
    validate(store, id, 'observed');
    kairos.portal(item, { content: 'of another person' });
    await passes(1);
    assert.equal(retryRejected(store), 1);
    assert.deepEqual(await passes(), [0, 0, 0]);
    assert.deepEqual([kairos.items.get(item).payload.content, get().sync.state, syncStatus(store).rejected], ['of another person', 'synced', 0]);
  });

  test('one that an earlier version put back to send does not go over a text that changed in Kairos', async () => {
    const { store, kairos, id, item, passes, get } = await start({ left: 'cut, refused and undone' });
    const { reason, server_code, rejected_at, http_status, ...sync } = get().sync;
    store.patch(id, { sync: { ...sync, state: 'pending' } });
    kairos.portal(item, { content: 'of another person' });
    await passes();
    assert.ok(get().sync.conflict);
    assert.equal(kairos.items.get(item).payload.content, 'of another person');
  });

  test('a retry never sends over a newer text in Kairos, nor hides one that did not go up', async () => {
    // Only the version is known after a cut: Kairos refuses the next one if it is not the one it has.
    const mine = await start({ left: 'refused' });
    Object.assign(mine.kairos, { cut: true, refuses: 'forbidden' }); await mine.passes(1); mine.kairos.cut = false; await mine.passes(1);
    validate(mine.store, mine.id, 'observed');
    mine.kairos.portal(mine.item, { content: 'newer' });
    await mine.passes(1);
    retryRejected(mine.store);
    assert.deepEqual(await mine.passes(), [0, 0, 0]);
    assert.deepEqual([mine.kairos.items.get(mine.item).payload.content, mine.get().sync.conflict?.kind], ['newer', 'live']);

    // 1.10.0 took the version of Kairos for its own after a cut, so nobody knows: the user decides.
    const old = await start({ left: 'cut, refused and undone' }), forbidden = { server_code: 'forbidden', reason: 'no' };
    old.kairos.portal(old.item, { content: 'newer' });
    old.store.patch(old.id, { sync: { ...old.get().sync, ...forbidden, version: 2 } });
    retryRejected(old.store);
    assert.deepEqual(await old.passes(), [0, 0, 0]);
    assert.ok(old.get().sync.conflict);
    assert.equal(old.kairos.items.get(old.item).payload.content, 'newer');
    await syncPass(old.store, old.kairos, { resolution: { id: old.id, choice: 'keep-local' } });
    await old.passes(1);
    assert.deepEqual([old.kairos.items.get(old.item).payload.content, old.get().sync.conflict], ['text', undefined]);

    // The same from an export of 1.10.0, which does not have the ids of the upload.
    const from = await start({ left: 'cut, refused and undone' }), { event, ...sync } = from.get().sync, id = 'from-export';
    const other = openStore(repo, { env: { LOCALAPPDATA: join(home, id), XDG_STATE_HOME: join(home, id) } });
    other.adopt([{ ...from.get(), sync: { ...sync, ...forbidden } }], { keepSync: true });
    from.kairos.portal(from.item, { content: 'newer' });
    retryRejected(other);
    await syncPass(other, from.kairos);
    assert.ok(other.get(from.id).sync.conflict);
    assert.equal(from.kairos.items.get(from.item).payload.content, 'newer');
  });

  test('one refused or waiting that looks equal to Kairos is not taken for it: the text there decides', async () => {
    for (const state of ['pending', 'rejected']) for (const session of [false, true]) {
      const label = `${state} ${session}`, { store, kairos, id, item, passes, get } = await start({ session, left: 'refused' }), { reason, server_code, rejected_at, http_status, ...sync } = get().sync;
      const equal = { ...sync, state, version: 2, hash: get().hash, validation: get().validation_status, ...(state === 'rejected' ? { server_code: 'invalid_event', reason: 'no' } : {}) };
      kairos.portal(item, { content: 'of another person' });
      store.patch(id, { sync: equal });
      retryRejected(store);
      await passes();
      assert.ok(get().sync.conflict, label);
      assert.equal(kairos.items.get(item).payload.content, 'of another person', label);
    }
  });

  test('one forgotten before Kairos answers what it has is deleted there, but not the text of another person', async () => {
    for (const changed of [false, true]) {
      const { store, kairos, id, item, passes, get } = await start({ left: 'refused' });
      kairos.refuses = 'forbidden';
      await passes(1);
      validate(store, id, 'observed');
      const callTool = kairos.callTool;
      kairos.callTool = async () => { throw Object.assign(new Error('no network'), { code: 'transient' }); };
      await passes(1);
      kairos.callTool = callTool;
      assert.equal(get().sync.version, 0);
      kairos.refuses = null;
      if (changed) { kairos.portal(item, { content: 'of another person' }); await passes(1); assert.ok(get().sync.conflict); }
      forget(store, id);
      await passes();
      // Kairos refuses the one over another version: that deletion waits.
      const { event_type: type, version, payload } = kairos.items.get(item);
      assert.deepEqual([type, version, payload.content, tombstoneStatus(store).pending], changed ? ['note', 2, 'of another person', 1] : ['delete', 2, '', 0]);
    }
  });

  test('a cleaned session keeps the validation that it has in Kairos', async () => {
    for (const left of ['cut', 'cut and refused']) {
      const { store, kairos, id, item, passes, get } = await start({ session: true, left });
      kairos.items.get(item).payload.validation_status = 'validated';
      const { sync } = get();
      if (left === 'cut') store.patch(id, { sync: { ...sync, event: { ...sync.event, payload: { ...sync.event.payload, validation_status: 'validated' } } } });
      assert.deepEqual(await passes(), [0, 1, 0], left);  // a pass compares the text first
      const { payload } = kairos.items.get(item);
      assert.deepEqual([payload.validation_status, payload.evidence, get().validation_status], ['validated', ['Already validated in version 1 of this entry'], 'validated'], left);
      // The same with this version: cut, refused, and sent when the user asks.
      store.patch(id, { sync: { ...get().sync, hash: null, scrubbed: get().hash } });
      Object.assign(kairos, { cut: true, refuses: 'forbidden' }); await passes(1);
      assert.equal(get().sync.state, 'uncertain');
      kairos.cut = false; await passes();
      assert.deepEqual([get().sync.state, get().sync.remote_secret, get().sync.event], ['synced', 'refused', undefined]);
      kairos.refuses = null; retryRejected(store);
      assert.deepEqual(await passes(), [1, 0, 0]);
      assert.deepEqual([kairos.items.get(item).version, kairos.items.get(item).payload.validation_status], [3, 'validated']);
    }
  });

  test('a cleaned one is tried once more, and says that the validation comes from before', async () => {
    for (const refuses of [null, 'forbidden']) {
      const { store, kairos, id, item, passes, get } = await start({ left: 'refused' });
      await passes(1);
      store.patch(id, { sync: { ...get().sync, remote_secret: 'refused' } });
      kairos.refuses = refuses;
      const uploads = kairos.calls.length;
      await passes();
      assert.deepEqual([kairos.calls.length - uploads, get().sync.remote_secret], refuses ? [1, 'refused'] : [1, undefined]);
      assert.deepEqual(kairos.calls.at(-1).payload.evidence, ['Already validated in version 2 of this entry']);
      if (!refuses) assert.equal(kairos.items.get(item).version, 3);
    }
  });

  test('one refused with its evidence waits for the user, whatever the reason, and loses nothing', async () => {
    for (const refuses of ['evidence_required', 'forbidden']) for (const first of [true, false]) {
      const label = `${refuses} ${first}`, { store, kairos, id, item, passes, get } = await start({ first, left: 'refused' });
      Object.assign(kairos, { cut: true, refuses });
      await passes(1);
      assert.equal(get().sync.state, 'uncertain', label);
      kairos.cut = false;
      const uploads = kairos.calls.length;
      await passes();
      assert.deepEqual([kairos.calls.length - uploads, get().sync.state, get().validation_status], [1, 'rejected', 'validated'], label);
      if (!first) assert.deepEqual([get().sync.version, get().sync.unsure], [1, true], 'only the version is sure');
      const other = openStore(repo, { env: { LOCALAPPDATA: join(home, `i-${id}`), XDG_STATE_HOME: join(home, `i-${id}`) } }), file = join(home, `${id}.jsonl`);
      writeFileSync(file, exportText(store).text);
      importFile(other, file);
      assert.deepEqual([other.get(id).sync.evidence, other.get(id).sync.unsure], [get().sync.evidence, get().sync.unsure], 'also after an import');
      kairos.refuses = null;
      assert.equal(retryRejected(store), 1);
      assert.deepEqual(await passes(), [1, 0, 0], label);
      assert.deepEqual([kairos.items.get(item).payload.validation_status, store.get(id).validation_status, get().sync.state], ['validated', 'validated', 'synced'], label);
    }
  });
});
