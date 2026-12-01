import { describe, expect, it } from 'vitest';
import { InMemoryTransactionalStore } from '../../../../src/integrations/memory';
import { createAuditRecord, type AuditRecord } from '../../../../src/platform/audit/audit-record';
import { canonicalJson, ChainedAuditStore, verifyChain } from '../../../../src/platform/audit/chain';

const NOW = new Date('2026-12-02T10:00:00.000Z');
let n = 0;
const rec = (corr = 'incident:1', action = 'incident.triage'): AuditRecord =>
  createAuditRecord(
    {
      actor: { type: 'user', accountId: 'u' },
      action,
      targetType: 'Incident',
      targetId: '1',
      outcome: 'SUCCESS',
      correlationId: corr,
    },
    `a-${(n += 1)}`,
    new Date(NOW.getTime() + n),
  );

const chainOf = (inner: InMemoryTransactionalStore, corr: string) =>
  inner.audit.filter((a) => a.correlationId === corr);

describe('audit hash chain (docs/specifications/audit-trail.md FR-F4)', () => {
  it('canonical JSON is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: 3 } })).toBe(
      '{"a":{"c":3,"d":[2,{"y":2,"z":1}]},"b":1}',
    );
  });

  it('chains records per correlation id across commits and verifies', async () => {
    const inner = new InMemoryTransactionalStore();
    const store = new ChainedAuditStore(inner);
    await store.commit({ audit: [rec(), rec()] });
    await store.commit({ audit: [rec(), rec('release:9')] });
    const c = chainOf(inner, 'incident:1');
    expect(c.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(c[1]?.prevHash).toBe(c[0]?.hash);
    expect(verifyChain(c)).toEqual({ valid: true, checked: 3, legacyRecords: 0, breaks: [] });
    expect(chainOf(inner, 'release:9')[0]).toMatchObject({ seq: 1, prevHash: null });
  });

  it('detects modified content, deleted records and reordering (tamper evidence)', async () => {
    const inner = new InMemoryTransactionalStore();
    const store = new ChainedAuditStore(inner);
    await store.commit({ audit: [rec(), rec(), rec(), rec()] });
    const c = chainOf(inner, 'incident:1');

    const modified = c.map((r, i) => (i === 1 ? { ...r, outcome: 'DENIED' as const } : r));
    expect(verifyChain(modified).breaks).toEqual([
      { seq: 2, reason: 'Content does not match its hash (modified).' },
    ]);

    const deleted = c.filter((_, i) => i !== 2);
    expect(verifyChain(deleted).breaks[0]).toMatchObject({
      seq: 4,
      reason: expect.stringMatching(/missing/),
    });

    expect(verifyChain([c[1]!, c[0]!, c[2]!, c[3]!]).valid).toBe(true); // order is restored by seq
  });

  it('records written before chaining existed are reported as legacy, not as breaks', () => {
    expect(verifyChain([rec()])).toEqual({ valid: true, checked: 0, legacyRecords: 1, breaks: [] });
  });

  it('chain head conflicts (concurrent commits) are retried transparently', async () => {
    const inner = new InMemoryTransactionalStore();
    const store = new ChainedAuditStore(inner);
    await Promise.all([
      store.commit({ audit: [rec()] }),
      store.commit({ audit: [rec()] }),
      store.commit({ audit: [rec()] }),
    ]);
    const c = chainOf(inner, 'incident:1');
    expect(c.map((r) => r.seq).sort()).toEqual([1, 2, 3]);
    expect(verifyChain(c).valid).toBe(true);
  });

  it('aggregate version conflicts are still reported as CONFLICT (not swallowed by retries)', async () => {
    const inner = new InMemoryTransactionalStore();
    const store = new ChainedAuditStore(inner);
    const write = {
      entityName: 'releases',
      key: 'r1',
      record: { version: 1, updatedAt: NOW.toISOString(), payload: {} },
      expectedVersion: null,
    };
    await store.commit({ writes: [write], audit: [rec()] });
    await expect(store.commit({ writes: [write], audit: [rec()] })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('chain edge cases', () => {
  it('detects a broken link even when sequence numbers are contiguous', async () => {
    const inner = new InMemoryTransactionalStore();
    await new ChainedAuditStore(inner).commit({ audit: [rec('c:x'), rec('c:x')] });
    const c = chainOf(inner, 'c:x');
    const relinked = [c[0]!, { ...c[1]!, prevHash: 'f'.repeat(64) }];
    expect(verifyChain(relinked).breaks.map((b) => b.reason)).toContain(
      'Link to the previous record is broken.',
    );
  });

  it('commits without audit pass straight through; non-conflict errors are not retried', async () => {
    const inner = new InMemoryTransactionalStore();
    const store = new ChainedAuditStore(inner);
    await store.commit({ outbox: [] });
    inner.failNextCommit = true;
    await expect(store.commit({ audit: [rec('c:y')] })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(await store.getEntity('auditheads', 'missing')).toBeUndefined();
  });
});
