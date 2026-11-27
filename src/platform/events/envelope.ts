/** Versioned domain event envelope (docs/architecture/event-architecture.md). */
import { z } from 'zod';

export const eventActorSchema = z.strictObject({
  type: z.enum(['user', 'system', 'simulator']),
  accountId: z.string().min(1).max(128).optional(),
});

export const envelopeSchema = z.strictObject({
  eventId: z.uuid(),
  type: z.string().regex(/^[A-Z][A-Za-z]+$/),
  schemaVersion: z.int().min(1),
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1).max(200),
  aggregateVersion: z.int().min(0),
  occurredAt: z.iso.datetime(),
  correlationId: z.string().min(1).max(200),
  causationId: z.string().min(1).max(200).optional(),
  actor: eventActorSchema.optional(),
  payload: z.unknown(),
});

export type EventEnvelope<P = unknown> = Omit<z.infer<typeof envelopeSchema>, 'payload'> & { payload: P };
export type EventActor = z.infer<typeof eventActorSchema>;
