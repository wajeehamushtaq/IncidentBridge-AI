/**
 * Async consumer for the `domain-events` queue (ADR-0005).
 * - Validates the envelope and the versioned payload (invalid events are never retried).
 * - Deduplicates with consumeOnce, then runs the idempotent side effects.
 * - Retries transient failures with backoff, and after MAX_ATTEMPTS writes to the failed-events store.
 */
import { InvocationError, InvocationErrorCode, type AsyncEvent } from '@forge/events';
import { createAppServices } from '../integrations/forge/composition';
import { log } from '../integrations/forge/log';
import { createDomainEventHandler } from '../modules/orchestration/application/event-handlers';
import type { EventEnvelope } from '../platform/events/envelope';
import { consumeOnce } from '../platform/events/idempotent-consumer';
import { parseEvent } from '../platform/events/registry';
import { AppError } from '../shared/result';

const CONSUMER = 'domain-events';
const MAX_ATTEMPTS = 5;

export async function handler(event: AsyncEvent): Promise<InvocationError | undefined> {
  const svc = createAppServices();
  const attempt = (event.retryContext?.retryCount ?? 0) + 1;
  let envelope: EventEnvelope | undefined;
  try {
    envelope = parseEvent(event.body);
    const dispatch = createDomainEventHandler({
      orchestration: svc.orchestration,
      learning: svc.learning,
      log,
    });
    const outcome = await consumeOnce(svc.kv, svc.clock, CONSUMER, envelope, dispatch);
    // Delivered: remove from the outbox so the reconciler does not re-push it.
    await svc.kv.delete(`outbox:${envelope.eventId}`);
    log('event consumed', {
      consumer: CONSUMER,
      eventId: envelope.eventId,
      eventType: envelope.type,
      outcome,
      attempt,
    });
    return undefined;
  } catch (err) {
    const nonRetryable = err instanceof AppError && err.code === 'VALIDATION_ERROR';
    if (nonRetryable || attempt >= MAX_ATTEMPTS) {
      const id = envelope?.eventId ?? event.eventId;
      await svc.kv.set(`failed:${id}`, {
        body: event.body,
        error: err instanceof Error ? err.message : String(err),
        attempts: attempt,
        failedAt: svc.clock.now().toISOString(),
      });
      log('event moved to failed-events', { consumer: CONSUMER, eventId: id, attempt, error: String(err) });
      return undefined;
    }
    log('event retry scheduled', {
      consumer: CONSUMER,
      eventId: envelope?.eventId,
      attempt,
      error: String(err),
    });
    return new InvocationError({
      retryAfter: Math.min(900, 30 * 2 ** (attempt - 1)),
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
      retryData: { attempt },
    });
  }
}
