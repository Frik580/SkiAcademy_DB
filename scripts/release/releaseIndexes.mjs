// CA-OPS-01: Production Firestore index phase. Creates exactly the approved LIVE indexes, waits
// for READY and deletes only indexes the owner confirmed separately. TEST-only indexes are
// rejected by validatePlan before this code runs; this phase re-checks the live delta.
import { isDeepStrictEqual as equal } from 'node:util';
import { PROJECT, canonicalIndex, collectionGroupOf, indexKey } from './releasePlanner.mjs';

const base = 'v1/projects/' + PROJECT + '/databases/(default)/collectionGroups';
const listPath = base + '/-/indexes';

export function createIndexApplier({
  writer,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  timeoutMs = 30 * 60000,
  pollMs = 15000,
  now = Date.now,
  log = console.log,
} = {}) {
  return async function applyIndexes(approval, reader, report) {
    const list = async () => (await reader.get('firestore', listPath)).indexes ?? [];
    const before = await list();
    if (!equal(before.map((i) => i.name).sort(), approval.baseline.indexes))
      throw new Error('index baseline drift');
    const existing = new Set(
      before.map((i) => indexKey({ ...i, collectionGroup: collectionGroupOf(i.name) }))
    );
    for (const spec of approval.indexDelta) {
      if (existing.has(indexKey(spec))) throw new Error('index already exists ' + indexKey(spec));
      const { collectionGroup, queryScope, fields } = canonicalIndex(spec);
      log(
        'Creating index ' + collectionGroup + ' (' + fields.map((f) => f.fieldPath).join(', ') + ')'
      );
      await writer.post('firestore', base + '/' + collectionGroup + '/indexes', {
        queryScope,
        fields,
      });
    }
    for (const name of approval.indexDeletes ?? []) {
      if (!before.some((i) => i.name === name))
        throw new Error('index to delete is absent ' + name);
      log('Deleting confirmed index ' + name);
      await writer.delete('firestore', 'v1/' + name);
    }
    const deadline = now() + timeoutMs;
    const wanted = new Map(approval.indexDelta.map((spec) => [indexKey(spec), null]));
    for (;;) {
      const current = await list();
      const baselineNames = new Set(approval.baseline.indexes);
      const added = current.filter((i) => !baselineNames.has(i.name));
      const removed = approval.baseline.indexes.filter(
        (name) => !current.some((i) => i.name === name)
      );
      for (const index of added) {
        const key = indexKey({ ...index, collectionGroup: collectionGroupOf(index.name) });
        if (!wanted.has(key)) throw new Error('unexpected index ' + index.name);
        wanted.set(key, index);
      }
      const unexpected = removed.filter((name) => !(approval.indexDeletes ?? []).includes(name));
      if (unexpected.length) throw new Error('unexpected index removal ' + unexpected.join(', '));
      const done =
        [...wanted.values()].every((index) => index?.state === 'READY') &&
        equal(removed.sort(), [...(approval.indexDeletes ?? [])].sort());
      if (done) {
        report.createdIndexes = [...wanted.values()].map((index) => index.name).sort();
        report.deletedIndexes = [...(approval.indexDeletes ?? [])];
        return report;
      }
      if (now() > deadline) throw new Error('indexes not READY before timeout');
      await sleep(pollMs);
    }
  };
}
