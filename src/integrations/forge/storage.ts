/**
 * Forge storage adapters (ADR-0003/0004).
 * Transaction conditions only apply to Custom Entity Store records (verified in @forge/kvs 2.x types),
 * so every versioned aggregate is stored as an entity with a top-level `version` attribute.
 */
import { Filter, FilterConditions, kvs, ForgeKvsAPIError, Sort, WhereConditions } from '@forge/kvs';
import { AUDIT_ENTITY, toAuditEntity } from '../../platform/audit/audit-record';
import type {
  EntityListOptions,
  EntityQuery,
  EntityRecord,
  KeyValueStore,
  TransactionalStore,
  TtlOptions,
  UnitOfWork,
} from '../../shared/ports';
import { AppError } from '../../shared/result';

export const MAX_TRANSACTION_OPS = 25;

const ttl = (o?: TtlOptions) =>
  o?.ttlSeconds ? { ttl: { value: o.ttlSeconds, unit: 'SECONDS' as const } } : {};

export class ForgeKeyValueStore implements KeyValueStore {
  async get<T>(key: string): Promise<T | undefined> {
    return kvs.get<T>(key);
  }
  async set<T>(key: string, value: T, options?: TtlOptions): Promise<void> {
    await kvs.set(key, value, ttl(options));
  }
  async setIfAbsent<T>(key: string, value: T, options?: TtlOptions): Promise<boolean> {
    try {
      await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS', ...ttl(options) });
      return true;
    } catch (err) {
      // The error code for "key exists" is not documented in the package. Confirm by reading the key
      // (verified on the site through ops.selfTest).
      if ((await kvs.get(key)) !== undefined) return false;
      throw err;
    }
  }
  async delete(key: string): Promise<void> {
    await kvs.delete(key);
  }
  async listByPrefix<T>(prefix: string, limit: number): Promise<{ key: string; value: T }[]> {
    const page = await kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(limit).getMany<T>();
    return page.results.map((r) => ({ key: r.key, value: r.value }));
  }
}

export function classifyKvsError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ForgeKvsAPIError) {
    const code = String(err.code ?? '');
    const status = err.responseDetails?.status;
    // Verified on site: KEY_CONFLICT (409) for FAIL_IF_EXISTS, CONDITIONAL_CHECK_FAILED (400) for transaction conditions.
    if (
      code === 'CONDITIONAL_CHECK_FAILED' ||
      code === 'KEY_CONFLICT' ||
      status === 409 ||
      status === 412 ||
      /CONDITION|CONFLICT|PRECONDITION|EXISTS/i.test(code)
    ) {
      return new AppError('CONFLICT', 'The record was changed by someone else. Reload and try again.', [
        code,
      ]);
    }
    if (status === 429)
      return new AppError('DEPENDENCY_UNAVAILABLE', 'Storage is rate limited. Try again shortly.', [code]);
    return new AppError('DEPENDENCY_UNAVAILABLE', 'Storage request failed.', [code || String(status)]);
  }
  return new AppError('INTERNAL', 'Unexpected storage error.');
}

export class ForgeTransactionalStore implements TransactionalStore {
  async getEntity<P>(entityName: string, key: string): Promise<EntityRecord<P> | undefined> {
    return kvs.entity<EntityRecord<P>>(entityName).get(key);
  }

  async commit(work: UnitOfWork): Promise<void> {
    const writes = work.writes ?? [];
    const audit = work.audit ?? [];
    const outbox = work.outbox ?? [];
    const ops = writes.length + audit.length + outbox.length;
    if (ops === 0) return;
    if (ops > MAX_TRANSACTION_OPS) {
      throw new AppError(
        'INTERNAL',
        `Unit of work has ${ops} operations; the limit is ${MAX_TRANSACTION_OPS}.`,
      );
    }

    const tx = kvs.transact();
    for (const w of writes) {
      if (w.expectedVersion === undefined) {
        tx.set(w.key, w.record, { entityName: w.entityName });
      } else {
        const conditions =
          w.expectedVersion === null
            ? new Filter<EntityRecord>().and('version', FilterConditions.notExists())
            : new Filter<EntityRecord>().and('version', FilterConditions.equalTo(w.expectedVersion));
        tx.set(w.key, w.record, { entityName: w.entityName, conditions });
      }
    }
    for (const a of audit) tx.set(a.id, toAuditEntity(a), { entityName: AUDIT_ENTITY });
    for (const e of outbox) tx.set(`outbox:${e.eventId}`, { envelope: e, deliveredAt: null });

    try {
      await tx.execute();
    } catch (err) {
      throw classifyKvsError(err);
    }
  }
}

export class ForgeEntityQuery implements EntityQuery {
  async list<P>(
    entityName: string,
    o: EntityListOptions,
  ): Promise<{ items: EntityRecord<P>[]; cursor?: string }> {
    let q = kvs
      .entity<EntityRecord<P>>(entityName)
      .query()
      .index(o.index, o.partition ? { partition: o.partition } : undefined)
      .sort(o.sort === 'ASC' ? Sort.ASC : Sort.DESC)
      .limit(o.limit);
    if (o.cursor) q = q.cursor(o.cursor);
    try {
      const page = await q.getMany();
      const items = page.results.map((r) => r.value);
      return page.nextCursor ? { items, cursor: page.nextCursor } : { items };
    } catch (err) {
      throw classifyKvsError(err);
    }
  }
}
