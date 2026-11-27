/**
 * In-memory adapters for tests and local runs. They copy the Forge semantics we rely on:
 * - setIfAbsent is atomic (KVS keyPolicy FAIL_IF_EXISTS);
 * - commit is all-or-nothing with version checks (kvs.transact with conditions);
 * - a transaction holds at most 25 operations.
 */
import type { AuditRecord } from '../../platform/audit/audit-record';
import type { EventEnvelope } from '../../platform/events/envelope';
import type {
  Clock,
  EntityRecord,
  EventPublisher,
  IdGenerator,
  KeyValueStore,
  TransactionalStore,
  TtlOptions,
  UnitOfWork,
} from '../../shared/ports';
import { AppError } from '../../shared/result';

export const MAX_TRANSACTION_OPS = 25;

const clone = <T>(v: T): T => structuredClone(v);

export class FixedClock implements Clock {
  constructor(private current: Date = new Date('2026-12-01T10:00:00.000Z')) {}
  now(): Date {
    return new Date(this.current);
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `00000000-0000-4000-8000-${this.n.toString().padStart(12, '0')}`;
  }
}

export class InMemoryKeyValueStore implements KeyValueStore {
  private readonly data = new Map<string, { value: unknown; expiresAt?: number }>();
  constructor(private readonly clock: Clock) {}

  private live(key: string) {
    const e = this.data.get(key);
    if (e?.expiresAt !== undefined && e.expiresAt <= this.clock.now().getTime()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  private entry(value: unknown, options?: TtlOptions) {
    return options?.ttlSeconds
      ? { value: clone(value), expiresAt: this.clock.now().getTime() + options.ttlSeconds * 1000 }
      : { value: clone(value) };
  }

  async get<T>(key: string): Promise<T | undefined> {
    const e = this.live(key);
    return e ? clone(e.value as T) : undefined;
  }
  async set<T>(key: string, value: T, options?: TtlOptions): Promise<void> {
    this.data.set(key, this.entry(value, options));
  }
  async setIfAbsent<T>(key: string, value: T, options?: TtlOptions): Promise<boolean> {
    if (this.live(key)) return false;
    this.data.set(key, this.entry(value, options));
    return true;
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
  keys(): string[] {
    return [...this.data.keys()].filter((k) => this.live(k));
  }
}

export class InMemoryTransactionalStore implements TransactionalStore {
  readonly entities = new Map<string, EntityRecord>();
  readonly audit: AuditRecord[] = [];
  readonly outbox = new Map<string, EventEnvelope>();
  /** Test hook: make the next commit fail, to check that nothing partial is written. */
  failNextCommit = false;

  private static k(entityName: string, key: string) {
    return `${entityName}/${key}`;
  }

  async getEntity<P>(entityName: string, key: string): Promise<EntityRecord<P> | undefined> {
    const r = this.entities.get(InMemoryTransactionalStore.k(entityName, key));
    return r ? (clone(r) as EntityRecord<P>) : undefined;
  }

  async commit(work: UnitOfWork): Promise<void> {
    const writes = work.writes ?? [];
    const audit = work.audit ?? [];
    const outbox = work.outbox ?? [];
    const ops = writes.length + audit.length + outbox.length;
    if (ops > MAX_TRANSACTION_OPS) {
      throw new AppError(
        'INTERNAL',
        `Unit of work has ${ops} operations; the limit is ${MAX_TRANSACTION_OPS}.`,
      );
    }
    // Check every condition before writing anything (all or nothing).
    for (const w of writes) {
      if (w.expectedVersion === undefined) continue;
      const current = this.entities.get(InMemoryTransactionalStore.k(w.entityName, w.key));
      const ok = w.expectedVersion === null ? current === undefined : current?.version === w.expectedVersion;
      if (!ok) {
        throw new AppError(
          'CONFLICT',
          `${w.entityName} '${w.key}' was changed by someone else. Reload and try again.`,
        );
      }
    }
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Simulated storage failure.');
    }
    for (const w of writes)
      this.entities.set(InMemoryTransactionalStore.k(w.entityName, w.key), clone(w.record));
    this.audit.push(...clone(audit));
    for (const e of outbox) this.outbox.set(e.eventId, clone(e));
  }
}

export class RecordingPublisher implements EventPublisher {
  readonly published: EventEnvelope[] = [];
  failNext = false;
  async publish(events: EventEnvelope[]): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('queue unavailable');
    }
    this.published.push(...events);
  }
}
