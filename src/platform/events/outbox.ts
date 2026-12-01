/**
 * Outbox redelivery (ADR-0005). Events are written to `outbox:{eventId}` in the same transaction as the state change.
 * The consumer deletes the entry once it has processed the event. Entries still present after the grace period
 * are re-pushed. Consumers are idempotent, so a duplicate push is harmless.
 */
import type { Clock, EventPublisher, KeyValueStore } from '../../shared/ports';
import type { EventEnvelope } from './envelope';

export const OUTBOX_PREFIX = 'outbox:';
export const REDELIVERY_GRACE_MS = 5 * 60 * 1000;

export async function redeliverOutbox(
  deps: { kv: KeyValueStore; publisher: EventPublisher; clock: Clock },
  limit = 50,
): Promise<number> {
  const entries = await deps.kv.listByPrefix<{ envelope: EventEnvelope }>(OUTBOX_PREFIX, limit);
  const cutoff = deps.clock.now().getTime() - REDELIVERY_GRACE_MS;
  const stale = entries.filter((e) => e.value?.envelope && Date.parse(e.value.envelope.occurredAt) < cutoff);
  if (stale.length > 0) await deps.publisher.publish(stale.map((e) => e.value.envelope));
  return stale.length;
}
