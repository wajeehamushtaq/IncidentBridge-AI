/**
 * Async consumer for the `domain-events` queue (ADR-0005).
 * - Validates the envelope and the versioned payload (invalid events are never retried).
 * - Deduplicates with consumeOnce.
 * - Retries transient failures with backoff, and after MAX_ATTEMPTS writes to the failed-events store.
 */
import { InvocationError, InvocationErrorCode, type AsyncEvent } from '@forge/events';
import { log } from '../integrations/forge/log';
import { ForgeKeyValueStore } from '../integrations/forge/storage';
import type { EventEnvelope } from '../platform/events/envelope';
import { consumeOnce } from '../platform/events/idempotent-consumer';
import { parseEvent } from '../platform/events/registry';
import { AppError } from '../shared/result';
import { systemClock } from '../shared/system';

const CONSUMER = 'domain-events';
const MAX_ATTEMPTS = 5;

async function dispatch(event: EventEnvelope): Promise<void> {
  switch (event.type) {
    case 'PolicyActivated':
      // Phase 1: no side effects beyond the audit already written by the command.
      // Later phases: refresh caches and re-evaluate open release gates.
      log('policy activated', { eventId: event.eventId, version: event.aggregateVersion });
      return;
    default:
      log('no consumer for event type', { eventId: event.eventId, eventType: event.type });
  }
}

export async function handler(event: AsyncEvent): Promise<InvocationError | undefined> {
  const kv = new ForgeKeyValueStore();
  const attempt = (event.retryContext?.retryCount ?? 0) + 1;
  let envelope: EventEnvelope | undefined;
  try {
    envelope = parseEvent(event.body);
    const outcome = await consumeOnce(kv, systemClock, CONSUMER, envelope, dispatch);
    const outboxKey = `outbox:${envelope.eventId}`;
    const outbox = await kv.get<{ envelope: EventEnvelope; deliveredAt: string | null }>(outboxKey);
    if (outbox && !outbox.deliveredAt)
      await kv.set(outboxKey, { ...outbox, deliveredAt: systemClock.now().toISOString() });
    log('event consumed', { consumer: CONSUMER, eventId: envelope.eventId, outcome, attempt });
    return undefined;
  } catch (err) {
    const nonRetryable = err instanceof AppError && err.code === 'VALIDATION_ERROR';
    if (nonRetryable || attempt >= MAX_ATTEMPTS) {
      const id = envelope?.eventId ?? event.eventId;
      await kv.set(`failed:${id}`, {
        body: event.body,
        error: err instanceof Error ? err.message : String(err),
        attempts: attempt,
        failedAt: systemClock.now().toISOString(),
      });
      log('event moved to failed-events', { consumer: CONSUMER, eventId: id, attempt, error: String(err) });
      return undefined;
    }
    log('event retry scheduled', { consumer: CONSUMER, eventId: envelope?.eventId, attempt });
    return new InvocationError({
      retryAfter: Math.min(900, 30 * 2 ** (attempt - 1)),
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
      retryData: { attempt },
    });
  }
}
