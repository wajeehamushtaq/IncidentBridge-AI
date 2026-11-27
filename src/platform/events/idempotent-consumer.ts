/**
 * At-least-once delivery means a consumer can see the same event more than once (ADR-0005).
 * consumeOnce claims a per-consumer marker before running the handler:
 *  - DONE marker: duplicate, skip.
 *  - IN_PROGRESS marker that is still fresh: another delivery is running, so retry later.
 *  - IN_PROGRESS marker that is stale (the worker probably crashed): take over.
 * Handlers must still be idempotent with respect to domain state. The marker is an optimisation and a guard, not a guarantee.
 */
import { AppError } from '../../shared/result';
import type { Clock, KeyValueStore } from '../../shared/ports';
import type { EventEnvelope } from './envelope';

export const PROCESSED_TTL_SECONDS = 7 * 24 * 3600;
export const STALE_CLAIM_MS = 15 * 60 * 1000;

interface Marker {
  status: 'IN_PROGRESS' | 'DONE';
  at: number;
}

export type ConsumeOutcome = 'processed' | 'duplicate';

export const processedKey = (consumer: string, eventId: string) => `processed:${consumer}:${eventId}`;

export async function consumeOnce(
  kv: KeyValueStore,
  clock: Clock,
  consumer: string,
  event: EventEnvelope,
  handler: (e: EventEnvelope) => Promise<void>,
): Promise<ConsumeOutcome> {
  const key = processedKey(consumer, event.eventId);
  const now = clock.now().getTime();
  const claim: Marker = { status: 'IN_PROGRESS', at: now };

  const claimed = await kv.setIfAbsent(key, claim, { ttlSeconds: PROCESSED_TTL_SECONDS });
  if (!claimed) {
    const existing = await kv.get<Marker>(key);
    if (existing?.status === 'DONE') return 'duplicate';
    if (existing && now - existing.at < STALE_CLAIM_MS) {
      throw new AppError('CONFLICT', `Event ${event.eventId} is already being processed by ${consumer}.`);
    }
    await kv.set(key, claim, { ttlSeconds: PROCESSED_TTL_SECONDS });
  }

  try {
    await handler(event);
  } catch (err) {
    // Release the claim so a retry can run the handler again.
    await kv.delete(key);
    throw err;
  }
  await kv.set<Marker>(
    key,
    { status: 'DONE', at: clock.now().getTime() },
    { ttlSeconds: PROCESSED_TTL_SECONDS },
  );
  return 'processed';
}
