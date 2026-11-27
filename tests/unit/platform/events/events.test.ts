import { describe, expect, it, vi } from 'vitest';
import { FixedClock, InMemoryKeyValueStore } from '../../../../src/integrations/memory';
import {
  consumeOnce,
  processedKey,
  STALE_CLAIM_MS,
} from '../../../../src/platform/events/idempotent-consumer';
import { createEvent, parseEvent } from '../../../../src/platform/events/registry';
import { AppError } from '../../../../src/shared/result';

const clock = new FixedClock();
const EID = '6f1c2b1e-1111-4a2b-9c3d-000000000001';

const event = () =>
  createEvent(
    {
      key: 'PolicyActivated@1',
      aggregateType: 'OrganizationConfiguration',
      aggregateId: 'active',
      aggregateVersion: 1,
      correlationId: 'corr-1',
      actor: { type: 'user', accountId: 'a1' },
      payload: { policyType: 'organization-configuration', version: 1, previousVersion: 0 },
    },
    EID,
    clock.now(),
  );

describe('event envelope and registry (contracts)', () => {
  it('creates a versioned envelope with all mandatory fields', () => {
    const e = event();
    expect(e).toMatchObject({
      eventId: EID,
      type: 'PolicyActivated',
      schemaVersion: 1,
      aggregateId: 'active',
      correlationId: 'corr-1',
      occurredAt: '2026-12-01T10:00:00.000Z',
    });
    expect(e.causationId).toBeUndefined();
  });

  it('round-trips through parseEvent', () => {
    expect(parseEvent(JSON.parse(JSON.stringify(event())))).toEqual(event());
  });

  it('rejects an unknown type/version (non-retryable)', () => {
    expect(() => parseEvent({ ...event(), schemaVersion: 2 })).toThrow(/Unknown event type\/version/);
  });

  it('rejects an invalid payload', () => {
    expect(() => parseEvent({ ...event(), payload: { policyType: 'x' } })).toThrow(AppError);
  });

  it('rejects envelopes with extra fields or a bad id', () => {
    expect(() => parseEvent({ ...event(), extra: 1 })).toThrow(/Invalid event envelope/);
    expect(() => parseEvent({ ...event(), eventId: 'not-a-uuid' })).toThrow(/Invalid event envelope/);
  });

  it('createEvent refuses an invalid payload at the source', () => {
    expect(() =>
      createEvent(
        {
          key: 'PolicyActivated@1',
          aggregateType: 'X',
          aggregateId: 'x',
          aggregateVersion: 1,
          correlationId: 'c',
          causationId: 'cause-1',
          payload: { policyType: 'organization-configuration', version: 0, previousVersion: 0 },
        },
        EID,
        clock.now(),
      ),
    ).toThrow();
  });
});

describe('consumeOnce (Scenario 6: duplicate delivery)', () => {
  it('runs the handler once for duplicate deliveries', async () => {
    const kv = new InMemoryKeyValueStore(clock);
    const handler = vi.fn().mockResolvedValue(undefined);
    expect(await consumeOnce(kv, clock, 'tasks', event(), handler)).toBe('processed');
    expect(await consumeOnce(kv, clock, 'tasks', event(), handler)).toBe('duplicate');
    expect(await consumeOnce(kv, clock, 'tasks', event(), handler)).toBe('duplicate');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('tracks consumers independently', async () => {
    const kv = new InMemoryKeyValueStore(clock);
    const handler = vi.fn().mockResolvedValue(undefined);
    await consumeOnce(kv, clock, 'a', event(), handler);
    await consumeOnce(kv, clock, 'b', event(), handler);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('releases the claim on failure so a retry can succeed', async () => {
    const kv = new InMemoryKeyValueStore(clock);
    const handler = vi.fn().mockRejectedValueOnce(new Error('jira 503')).mockResolvedValueOnce(undefined);
    await expect(consumeOnce(kv, clock, 'tasks', event(), handler)).rejects.toThrow('jira 503');
    expect(await kv.get(processedKey('tasks', EID))).toBeUndefined();
    expect(await consumeOnce(kv, clock, 'tasks', event(), handler)).toBe('processed');
  });

  it('refuses a concurrent delivery while a fresh claim is in progress', async () => {
    const kv = new InMemoryKeyValueStore(clock);
    await kv.set(processedKey('tasks', EID), { status: 'IN_PROGRESS', at: clock.now().getTime() });
    await expect(consumeOnce(kv, clock, 'tasks', event(), vi.fn())).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('takes over a stale claim (crashed worker)', async () => {
    const c = new FixedClock();
    const kv = new InMemoryKeyValueStore(c);
    await kv.set(processedKey('tasks', EID), { status: 'IN_PROGRESS', at: c.now().getTime() });
    c.advance(STALE_CLAIM_MS + 1);
    const handler = vi.fn().mockResolvedValue(undefined);
    expect(await consumeOnce(kv, c, 'tasks', event(), handler)).toBe('processed');
    expect(handler).toHaveBeenCalledOnce();
  });
});
