/**
 * Storage self-test. It runs on the real site to verify the assumptions in ADR-0004.
 * Each transaction variant runs on its own and reports Forge's raw error (code, status, message, context),
 * so a platform rejection (for example HTTP 422) can be traced to one feature.
 * Writes only to the `selftest` entity and `selftest:*` keys, and cleans up after itself.
 */
import { randomUUID } from 'node:crypto';
import { Filter, FilterConditions, kvs, ForgeKvsAPIError } from '@forge/kvs';
import type { EntityRecord } from '../../shared/ports';
import { AppError } from '../../shared/result';
import { ForgeKeyValueStore } from './storage';

export interface SelfTestCheck {
  name: string;
  passed: boolean;
  detail: string;
}

const rawError = (err: unknown): string => {
  if (err instanceof ForgeKvsAPIError) {
    let ctx: string;
    try {
      ctx = JSON.stringify(err.context ?? {}).slice(0, 400);
    } catch {
      ctx = '(unserialisable)';
    }
    return `ForgeKvsAPIError code=${err.code} status=${err.responseDetails?.status} message="${String(err.message).slice(0, 300)}" context=${ctx}`;
  }
  if (err instanceof AppError) return `AppError ${err.code} [${err.reasons.join('; ')}]`;
  return err instanceof Error ? `${err.name}: ${err.message.slice(0, 300)}` : String(err);
};

type V = EntityRecord;
const rec = (version: number, id: string): V => ({
  version,
  updatedAt: new Date().toISOString(),
  payload: { id },
});

async function probe(
  checks: SelfTestCheck[],
  name: string,
  fn: () => Promise<string>,
  expectFailure = false,
) {
  try {
    const detail = await fn();
    checks.push({
      name,
      passed: !expectFailure,
      detail: expectFailure ? `UNEXPECTED success: ${detail}` : detail,
    });
  } catch (err) {
    checks.push({ name, passed: expectFailure, detail: rawError(err) });
  }
}

export async function runStorageSelfTest(): Promise<SelfTestCheck[]> {
  const checks: SelfTestCheck[] = [];
  const kv = new ForgeKeyValueStore();
  const id = randomUUID();
  const key = `selftest:${id}`;
  const E = 'diagnostics';
  const entityKeys = [`${id}-a`, `${id}-b`, `${id}-c`, `${id}-d`];

  // 1. Conditional create on plain KVS
  await probe(checks, 'kvs FAIL_IF_EXISTS', async () => {
    const first = await kv.setIfAbsent(key, { n: 1 }, { ttlSeconds: 300 });
    const second = await kv.setIfAbsent(key, { n: 2 });
    if (!(first && !second)) throw new Error(`first=${first} second=${second}`);
    return `first=${first} second=${second}`;
  });

  // 2. Plain entity write (no transaction): baseline for the entity schema
  await probe(checks, 'entity set (no transaction)', async () => {
    await kvs.entity<V>(E).set(entityKeys[0] as string, rec(1, id));
    const got = await kvs.entity<V>(E).get(entityKeys[0] as string);
    return `read back version=${got?.version}`;
  });

  // 3. Transaction: one entity set, no conditions
  await probe(checks, 'transact entity set (no conditions)', async () => {
    await kvs
      .transact()
      .set(entityKeys[1] as string, rec(1, id), { entityName: E })
      .execute();
    return 'ok';
  });

  // 4. Transaction: plain KVS key only
  await probe(checks, 'transact plain key set', async () => {
    await kvs.transact().set(`${key}:tx`, { n: 1 }).execute();
    return 'ok';
  });

  // 5. Transaction: entity set + plain key in the same transaction (mixed)
  await probe(checks, 'transact mixed entity + plain key', async () => {
    await kvs
      .transact()
      .set(entityKeys[2] as string, rec(1, id), { entityName: E })
      .set(`${key}:mixed`, { n: 1 })
      .execute();
    return 'ok';
  });

  // 6. Transaction: conditional update with equalTo on an existing entity
  await probe(checks, 'transact update condition equalTo(version)', async () => {
    await kvs
      .transact()
      .set(entityKeys[0] as string, rec(2, id), {
        entityName: E,
        conditions: new Filter<V>().and('version', FilterConditions.equalTo(1)),
      })
      .execute();
    return 'v1 -> v2';
  });

  // 7. Same with a stale version: must be rejected as a condition failure (and tells us the code)
  await probe(
    checks,
    'transact stale update rejected',
    async () => {
      await kvs
        .transact()
        .set(entityKeys[0] as string, rec(3, id), {
          entityName: E,
          conditions: new Filter<V>().and('version', FilterConditions.equalTo(1)),
        })
        .execute();
      return 'stale update succeeded';
    },
    true,
  );

  // 8. Transaction: create guarded by notExists on a new key
  await probe(checks, 'transact create condition notExists(version)', async () => {
    await kvs
      .transact()
      .set(entityKeys[3] as string, rec(1, id), {
        entityName: E,
        conditions: new Filter<V>().and('version', FilterConditions.notExists()),
      })
      .execute();
    return 'created';
  });

  // 9. Transaction check() on an existing entity plus an unconditional set
  await probe(checks, 'transact check(exists) + set', async () => {
    await kvs
      .transact()
      .check(entityKeys[0] as string, {
        entityName: E,
        conditions: new Filter<V>().and('version', FilterConditions.exists()),
      })
      .set(`${key}:check`, { n: 1 })
      .execute();
    return 'ok';
  });

  // Cleanup
  await Promise.all([
    kvs.delete(key).catch(() => undefined),
    kvs.delete(`${key}:tx`).catch(() => undefined),
    kvs.delete(`${key}:mixed`).catch(() => undefined),
    kvs.delete(`${key}:check`).catch(() => undefined),
    ...entityKeys.map((k) =>
      kvs
        .entity(E)
        .delete(k)
        .catch(() => undefined),
    ),
  ]);
  return checks;
}
