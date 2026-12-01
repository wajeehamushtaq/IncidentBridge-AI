/**
 * In-memory adapters for tests and local runs. They copy the Forge semantics we rely on:
 * - setIfAbsent is atomic (KVS keyPolicy FAIL_IF_EXISTS);
 * - commit is all-or-nothing with version checks (kvs.transact with conditions);
 * - a transaction holds at most 25 operations.
 */
import { AUDIT_ENTITY, toAuditEntity, type AuditRecord } from '../../platform/audit/audit-record';
import { checkEntityValue, ENTITY_INDEXES } from '../entity-indexes';
import type { EventEnvelope } from '../../platform/events/envelope';
import type {
  Clock,
  EntityListOptions,
  EntityQuery,
  EntityRecord,
  EventPublisher,
  IdGenerator,
  KeyValueStore,
  TransactionalStore,
  TtlOptions,
  UnitOfWork,
} from '../../shared/ports';
import { AppError } from '../../shared/result';
import type { LinkedJiraIssue } from '../../modules/release/domain/types';
import type {
  HistoricalIncident,
  HistoryContext,
  PreventionActionSummary,
} from '../../modules/risk/domain/risk-engine';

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
  async listByPrefix<T>(prefix: string, limit: number): Promise<{ key: string; value: T }[]> {
    return this.keys()
      .filter((k) => k.startsWith(prefix))
      .sort()
      .slice(0, limit)
      .map((k) => ({ key: k, value: clone(this.data.get(k)?.value as T) }));
  }
  keys(): string[] {
    return [...this.data.keys()].filter((k) => this.live(k));
  }
}

export class InMemoryTransactionalStore implements TransactionalStore, EntityQuery {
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
    // Forge rejects values that do not match the declared attribute types (HTTP 400/422). Mirror that.
    const typeProblems = [
      ...writes.flatMap((w) => checkEntityValue(w.entityName, w.record)),
      ...audit.flatMap((a) => checkEntityValue(AUDIT_ENTITY, toAuditEntity(a))),
    ];
    if (typeProblems.length > 0) {
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Storage request failed.', typeProblems);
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
    for (const a of audit) {
      this.entities.set(
        InMemoryTransactionalStore.k(AUDIT_ENTITY, a.id),
        clone(toAuditEntity(a)) as unknown as EntityRecord,
      );
    }
    for (const e of outbox) this.outbox.set(e.eventId, clone(e));
  }

  /** Mirrors Custom Entity Store index queries: partition equality, range sort, numeric cursor. */
  async list<P>(
    entityName: string,
    o: EntityListOptions,
  ): Promise<{ items: EntityRecord<P>[]; cursor?: string }> {
    const def = ENTITY_INDEXES[entityName]?.[o.index];
    if (!def) throw new AppError('INTERNAL', `Unknown index ${entityName}.${o.index}`);
    const prefix = `${entityName}/`;
    const rows = [...this.entities.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v)
      .filter((r) => def.partition.every((p, i) => r[p] === o.partition?.[i]))
      .sort((a, b) => {
        const x = a[def.range] as string | number;
        const y = b[def.range] as string | number;
        const d = x < y ? -1 : x > y ? 1 : 0;
        return o.sort === 'DESC' ? -d : d;
      });
    const start = o.cursor ? Number(o.cursor) : 0;
    const page = rows.slice(start, start + o.limit);
    const next = start + o.limit < rows.length ? String(start + o.limit) : undefined;
    return next
      ? { items: clone(page) as EntityRecord<P>[], cursor: next }
      : { items: clone(page) as EntityRecord<P>[] };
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

export class InMemoryHistory {
  data = new Map<string, { incidents: HistoricalIncident[]; preventionActions: PreventionActionSummary[] }>();
  unavailable = false;
  async forServices(serviceIds: string[]): Promise<HistoryContext> {
    if (this.unavailable) return { status: 'UNAVAILABLE' };
    const incidents = new Map<string, HistoricalIncident>();
    const actions = new Map<string, PreventionActionSummary>();
    for (const s of serviceIds) {
      for (const i of this.data.get(s)?.incidents ?? []) incidents.set(i.id, i);
      for (const p of this.data.get(s)?.preventionActions ?? []) actions.set(p.id, p);
    }
    return {
      status: 'AVAILABLE',
      incidents: [...incidents.values()],
      preventionActions: [...actions.values()],
    };
  }
}

export class InMemoryJiraLookup {
  issues = new Map<string, LinkedJiraIssue>();
  async lookup(keys: string[]) {
    return {
      found: keys.flatMap((k) => {
        const issue = this.issues.get(k);
        return issue ? [issue] : [];
      }),
      missing: keys.filter((k) => !this.issues.has(k)),
    };
  }
}

/** Fake Jira for orchestration tests: records calls and supports failure injection. */
export class FakeJira {
  issues = new Map<
    string,
    {
      key: string;
      labels: string[];
      summary: string;
      category: 'new' | 'indeterminate' | 'done';
      assignee: string | null;
    }
  >();
  links: { outward: string; inward: string; type: string }[] = [];
  createCalls = 0;
  failNextCreate: 'transient' | 'permanent' | null = null;
  private n = 0;

  async findByLabel(label: string): Promise<string | null> {
    return [...this.issues.values()].find((i) => i.labels.includes(label))?.key ?? null;
  }
  async createIssue(input: {
    projectKey: string;
    summary: string;
    labels: string[];
    assigneeAccountId: string | null;
  }) {
    this.createCalls += 1;
    if (this.failNextCreate) {
      const kind = this.failNextCreate;
      this.failNextCreate = null;
      const { TransientJiraError } = await import('../../modules/orchestration/application/ports');
      throw kind === 'transient'
        ? new TransientJiraError('Jira 503')
        : new Error('Jira 400: issue type not found');
    }
    this.n += 1;
    const key = `${input.projectKey}-${this.n}`;
    this.issues.set(key, {
      key,
      labels: input.labels,
      summary: input.summary,
      category: 'new',
      assignee: input.assigneeAccountId,
    });
    return { key };
  }
  async getStatuses(keys: string[]) {
    return new Map(
      keys.flatMap((k) => {
        const issue = this.issues.get(k);
        return issue ? [[k, issue.category] as const] : [];
      }),
    );
  }
  async linkIssues(outward: string, inward: string, type: string) {
    this.links.push({ outward, inward, type });
  }
}
