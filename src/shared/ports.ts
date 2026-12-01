import type { AuditRecord } from '../platform/audit/audit-record';
import type { EventEnvelope } from '../platform/events/envelope';

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(): string;
}

export interface TtlOptions {
  ttlSeconds?: number;
}

/** Plain key-value storage (Forge KVS in production). */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, options?: TtlOptions): Promise<void>;
  /** Atomically creates the key. Returns false if it already exists. */
  setIfAbsent<T>(key: string, value: T, options?: TtlOptions): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Lists keys with a prefix (bounded). Used by maintenance jobs, e.g. outbox redelivery. */
  listByPrefix<T>(prefix: string, limit: number): Promise<{ key: string; value: T }[]>;
}

/**
 * The stored shape of every versioned entity (Custom Entity Store in production).
 * `payload` holds the aggregate. Top-level fields are reserved for indexes and concurrency.
 */
export interface EntityRecord<P = unknown> {
  version: number;
  /** ISO-8601 UTC timestamp (string). Forge `integer` is 32-bit, so millisecond timestamps do not fit. */
  updatedAt: string;
  payload: P;
  [indexField: string]: unknown;
}

export interface EntityWrite {
  entityName: string;
  key: string;
  record: EntityRecord;
  /** null = must not exist yet (create). number = stored version must equal this (update). undefined = no check. */
  expectedVersion?: number | null;
}

/**
 * One atomic unit of work. State change, audit and outbox are written together or not at all (ADR-0004/0005).
 * Implementations throw AppError('CONFLICT') when a version check fails.
 */
export interface UnitOfWork {
  writes?: EntityWrite[];
  audit?: AuditRecord[];
  outbox?: EventEnvelope[];
}

export interface TransactionalStore {
  getEntity<P>(entityName: string, key: string): Promise<EntityRecord<P> | undefined>;
  commit(work: UnitOfWork): Promise<void>;
}

export interface EventPublisher {
  /** Best-effort push after commit. The outbox + reconciler guarantee eventual delivery. */
  publish(events: EventEnvelope[]): Promise<void>;
}

/** Facts about the caller that only the platform / Jira can provide (never the frontend). */
export interface PlatformIdentity {
  isJiraAdmin(accountId: string): Promise<boolean>;
}

export interface EntityListOptions {
  index: string;
  partition?: (string | number)[];
  limit: number;
  cursor?: string;
  sort?: 'ASC' | 'DESC';
}

/** Index-based listing (eventually consistent in Forge, so never use it for workflow guards). */
export interface EntityQuery {
  list<P>(
    entityName: string,
    options: EntityListOptions,
  ): Promise<{ items: EntityRecord<P>[]; cursor?: string }>;
}
