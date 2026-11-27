/**
 * Event registry: every (type, schemaVersion) pair has a payload schema.
 * Phases 2-5 add further events here (catalogue in docs/architecture/event-architecture.md).
 */
import { z } from 'zod';
import { AppError } from '../../shared/result';
import { envelopeSchema, type EventActor, type EventEnvelope } from './envelope';

export const EVENT_SCHEMAS = {
  'PolicyActivated@1': z.strictObject({
    policyType: z.enum(['organization-configuration']),
    version: z.int().min(1),
    previousVersion: z.int().min(0),
  }),
} as const;

type Key = keyof typeof EVENT_SCHEMAS;
type TypeOf<K extends string> = K extends `${infer T}@${string}` ? T : never;
type VersionOf<K extends string> = K extends `${string}@${infer V extends number}` ? V : never;
export type EventType = TypeOf<Key>;
export type PayloadOf<K extends Key> = z.infer<(typeof EVENT_SCHEMAS)[K]>;

export interface NewEvent<K extends Key> {
  key: K;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  causationId?: string;
  actor?: EventActor;
  payload: PayloadOf<K>;
}

export function createEvent<K extends Key>(
  e: NewEvent<K>,
  eventId: string,
  at: Date,
): EventEnvelope<PayloadOf<K>> {
  const [type, version] = e.key.split('@') as [TypeOf<K>, string];
  const payload = EVENT_SCHEMAS[e.key].parse(e.payload) as PayloadOf<K>;
  const env: EventEnvelope<PayloadOf<K>> = {
    eventId,
    type,
    schemaVersion: Number(version) as VersionOf<K>,
    aggregateType: e.aggregateType,
    aggregateId: e.aggregateId,
    aggregateVersion: e.aggregateVersion,
    occurredAt: at.toISOString(),
    correlationId: e.correlationId,
    payload,
  };
  if (e.causationId) env.causationId = e.causationId;
  if (e.actor) env.actor = e.actor;
  return env;
}

/**
 * Validates an incoming envelope and its versioned payload.
 * Throws a non-retryable AppError('VALIDATION_ERROR') for unknown or invalid events.
 */
export function parseEvent(raw: unknown): EventEnvelope {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success)
    throw new AppError(
      'VALIDATION_ERROR',
      'Invalid event envelope.',
      env.error.issues.map((i) => i.message),
    );
  const key = `${env.data.type}@${env.data.schemaVersion}`;
  const schema = (EVENT_SCHEMAS as Record<string, z.ZodType>)[key];
  if (!schema) throw new AppError('VALIDATION_ERROR', `Unknown event type/version '${key}'.`);
  const payload = schema.safeParse(env.data.payload);
  if (!payload.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Invalid payload for '${key}'.`,
      payload.error.issues.map((i) => i.message),
    );
  }
  return { ...env.data, payload: payload.data };
}
