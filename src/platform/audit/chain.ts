/**
 * Application-level tamper evidence for the audit trail (FR-F4). Not legal immutability: anyone with direct storage
 * access could rewrite a whole chain. Within the app it detects modified, deleted or inserted records.
 * Records are chained per correlationId: hash = sha256(prevHash + canonicalJson(record without chain fields)).
 * The chain head (seq, lastHash) is a versioned entity, updated in the same transaction as the records.
 */
import { createHash } from 'node:crypto';
import type { EntityRecord, TransactionalStore, UnitOfWork } from '../../shared/ports';
import { AppError } from '../../shared/result';
import type { AuditRecord } from './audit-record';

export const AUDIT_HEAD_ENTITY = 'auditheads';
const MAX_RETRIES = 3;

interface Head {
  seq: number;
  lastHash: string | null;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const content = (r: AuditRecord) => {
  const { seq: _seq, prevHash: _prev, hash: _hash, ...rest } = r;
  return rest;
};
const hashOf = (prevHash: string | null, r: AuditRecord) =>
  createHash('sha256')
    .update(`${prevHash ?? ''}|${canonicalJson(content(r))}`)
    .digest('hex');

const headKey = (correlationId: string) =>
  createHash('sha256').update(correlationId).digest('hex').slice(0, 40);

export class ChainedAuditStore implements TransactionalStore {
  constructor(private readonly inner: TransactionalStore) {}

  getEntity<P>(entityName: string, key: string): Promise<EntityRecord<P> | undefined> {
    return this.inner.getEntity<P>(entityName, key);
  }

  async commit(work: UnitOfWork): Promise<void> {
    const audit = work.audit ?? [];
    if (audit.length === 0) return this.inner.commit(work);
    for (let attempt = 0; ; attempt += 1) {
      const chained: AuditRecord[] = [];
      const headWrites = [];
      for (const corr of [...new Set(audit.map((a) => a.correlationId))]) {
        const key = headKey(corr);
        const rec = await this.inner.getEntity<Head>(AUDIT_HEAD_ENTITY, key);
        let head: Head = rec?.payload ?? { seq: 0, lastHash: null };
        for (const a of audit.filter((x) => x.correlationId === corr)) {
          const seq = head.seq + 1;
          const base = { ...a, seq, prevHash: head.lastHash };
          const full = { ...base, hash: hashOf(head.lastHash, base) };
          chained.push(full);
          head = { seq, lastHash: full.hash };
        }
        const version = (rec?.version ?? 0) + 1;
        headWrites.push({
          entityName: AUDIT_HEAD_ENTITY,
          key,
          record: { version, updatedAt: new Date().toISOString(), payload: head },
          expectedVersion: rec ? rec.version : null,
        });
      }
      try {
        return await this.inner.commit({
          ...work,
          writes: [...(work.writes ?? []), ...headWrites],
          audit: chained,
        });
      } catch (err) {
        // Retry only while the chain head could be the cause; an aggregate conflict repeats and is rethrown.
        if (err instanceof AppError && err.code === 'CONFLICT' && attempt < MAX_RETRIES) continue;
        throw err;
      }
    }
  }
}

export interface ChainVerification {
  valid: boolean;
  checked: number;
  legacyRecords: number;
  breaks: { seq: number; reason: string }[];
}

export function verifyChain(records: readonly AuditRecord[]): ChainVerification {
  const chained = records.filter((r) => r.seq !== undefined).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const breaks: ChainVerification['breaks'] = [];
  let prev: AuditRecord | null = null;
  for (const r of chained) {
    const seq = r.seq as number;
    const expectedSeq = (prev?.seq ?? 0) + 1;
    if (seq !== expectedSeq)
      breaks.push({ seq, reason: `Records ${expectedSeq}..${seq - 1} are missing (deleted).` });
    else if ((r.prevHash ?? null) !== (prev?.hash ?? null))
      breaks.push({ seq, reason: 'Link to the previous record is broken.' });
    if (hashOf(r.prevHash ?? null, r) !== r.hash)
      breaks.push({ seq, reason: 'Content does not match its hash (modified).' });
    prev = r;
  }
  return {
    valid: breaks.length === 0,
    checked: chained.length,
    legacyRecords: records.length - chained.length,
    breaks,
  };
}
