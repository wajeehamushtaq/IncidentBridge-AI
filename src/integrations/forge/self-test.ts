/**
 * Storage self-test. It runs on the real site to verify the assumptions in ADR-0004
 * (conditional create, version-checked updates, and the error codes Forge returns).
 * It writes only to the dedicated `selftest` entity and to `selftest:*` keys, and cleans up after itself.
 */
import { randomUUID } from 'node:crypto';
import { kvs, ForgeKvsAPIError } from '@forge/kvs';
import type { EntityRecord } from '../../shared/ports';
import { AppError } from '../../shared/result';
import { ForgeKeyValueStore, ForgeTransactionalStore } from './storage';

export interface SelfTestCheck {
  name: string;
  passed: boolean;
  detail: string;
}

const rawError = (err: unknown): string =>
  err instanceof ForgeKvsAPIError
    ? `ForgeKvsAPIError code=${err.code} status=${err.responseDetails?.status}`
    : err instanceof AppError
      ? `AppError ${err.code} [${err.reasons.join('; ')}]`
      : String(err);

export async function runStorageSelfTest(): Promise<SelfTestCheck[]> {
  const checks: SelfTestCheck[] = [];
  const id = randomUUID();
  const kv = new ForgeKeyValueStore();
  const store = new ForgeTransactionalStore();
  const key = `selftest:${id}`;

  // 1. Conditional create (FAIL_IF_EXISTS)
  try {
    const first = await kv.setIfAbsent(key, { n: 1 }, { ttlSeconds: 300 });
    let secondDetail = '';
    try {
      await kvs.set(key, { n: 2 }, { keyPolicy: 'FAIL_IF_EXISTS' });
      secondDetail = 'second raw set unexpectedly succeeded';
    } catch (err) {
      secondDetail = `second raw set rejected: ${rawError(err)}`;
    }
    const second = await kv.setIfAbsent(key, { n: 3 });
    checks.push({
      name: 'kvs FAIL_IF_EXISTS',
      passed: first && !second,
      detail: `first=${first} second=${second}; ${secondDetail}`,
    });
  } catch (err) {
    checks.push({ name: 'kvs FAIL_IF_EXISTS', passed: false, detail: rawError(err) });
  } finally {
    await kvs.delete(key).catch(() => undefined);
  }

  // 2. Versioned entity writes inside transactions
  const rec = (version: number): EntityRecord => ({ version, updatedAt: Date.now(), payload: { id } });
  try {
    await store.commit({
      writes: [{ entityName: 'selftest', key: id, record: rec(1), expectedVersion: null }],
    });
    checks.push({ name: 'transact create (version notExists)', passed: true, detail: 'created v1' });

    let dupDetail: string;
    try {
      await store.commit({
        writes: [{ entityName: 'selftest', key: id, record: rec(1), expectedVersion: null }],
      });
      dupDetail = 'UNEXPECTED: duplicate create succeeded';
    } catch (err) {
      dupDetail = rawError(err);
    }
    checks.push({
      name: 'transact duplicate create rejected',
      passed: dupDetail.includes('CONFLICT'),
      detail: dupDetail,
    });

    await store.commit({ writes: [{ entityName: 'selftest', key: id, record: rec(2), expectedVersion: 1 }] });
    checks.push({ name: 'transact update with correct version', passed: true, detail: 'v1 -> v2' });

    let staleDetail: string;
    try {
      await store.commit({
        writes: [{ entityName: 'selftest', key: id, record: rec(3), expectedVersion: 1 }],
      });
      staleDetail = 'UNEXPECTED: stale update succeeded';
    } catch (err) {
      staleDetail = rawError(err);
    }
    checks.push({
      name: 'transact stale update rejected',
      passed: staleDetail.includes('CONFLICT'),
      detail: staleDetail,
    });

    const final = await store.getEntity('selftest', id);
    checks.push({
      name: 'strongly consistent read',
      passed: final?.version === 2,
      detail: `version=${final?.version}`,
    });
  } catch (err) {
    checks.push({ name: 'transact versioned writes', passed: false, detail: rawError(err) });
  } finally {
    await kvs
      .entity('selftest')
      .delete(id)
      .catch(() => undefined);
  }
  return checks;
}
