import { describe, expect, it, vi } from 'vitest';
import {
  FixedClock,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  SequentialIds,
} from '../../src/integrations/memory';
import { handleIngest, type IngestDeps } from '../../src/platform/ingestion/handler';
import { signPayload } from '../../src/platform/ingestion/signature';
import { AppError } from '../../src/shared/result';

const SECRET = 'handler-test-secret-0123456789abcdef0123';
const clock = new FixedClock(new Date('2026-12-02T10:00:00.000Z'));
const ts = String(Math.floor(clock.now().getTime() / 1000));
let n = 0;

const validBody = JSON.stringify({
  schemaVersion: 1,
  type: 'HealthSignal',
  source: 'SIMULATOR',
  id: 'h-1',
  occurredAt: '2026-12-02T10:00:00.000Z',
  data: { service: 'booking-api', healthy: true },
});

const signed = (body: string, method = 'POST') => {
  const nonce = `nonce-0000-0000-${String((n += 1)).padStart(4, '0')}`;
  return {
    method,
    body,
    headers: {
      'x-ib-timestamp': [ts],
      'x-ib-nonce': [nonce],
      'x-ib-signature': [signPayload(SECRET, ts, nonce, body)],
    },
  };
};

const deps = (over: Partial<IngestDeps> = {}): IngestDeps & { store: InMemoryTransactionalStore } =>
  ({
    secret: SECRET,
    kv: new InMemoryKeyValueStore(clock),
    store: new InMemoryTransactionalStore(),
    clock,
    ids: new SequentialIds(),
    ingest: vi.fn().mockResolvedValue({ status: 'accepted', type: 'HealthSignal' }),
    ...over,
  }) as IngestDeps & { store: InMemoryTransactionalStore };

describe('ingestion handler responses (ADR-0006)', () => {
  it('202 for an accepted, signed, valid event', async () => {
    const d = deps();
    expect(await handleIngest(signed(validBody), d)).toMatchObject({
      statusCode: 202,
      body: { status: 'accepted' },
    });
  });

  it('200 for duplicates/ignored events', async () => {
    const d = deps({ ingest: vi.fn().mockResolvedValue({ status: 'duplicate' }) });
    expect((await handleIngest(signed(validBody), d)).statusCode).toBe(200);
  });

  it('405 for non-POST methods', async () => {
    expect((await handleIngest(signed(validBody, 'GET'), deps())).statusCode).toBe(405);
  });

  it('503 fail-closed without a secret; 413 for oversized bodies', async () => {
    expect((await handleIngest(signed(validBody), deps({ secret: undefined }))).body).toEqual({
      error: 'NOT_CONFIGURED',
    });
    expect((await handleIngest(signed('x'.repeat(70_000)), deps())).statusCode).toBe(413);
  });

  it('401 for a bad signature, audited without storing the payload', async () => {
    const d = deps();
    const req = signed(validBody);
    req.headers['x-ib-signature'] = ['sha256=' + 'a'.repeat(64)];
    expect(await handleIngest(req, d)).toEqual({ statusCode: 401, body: { error: 'UNAUTHENTICATED' } });
    expect(d.store.audit[0]).toMatchObject({
      action: 'ingest.authenticate',
      outcome: 'DENIED',
      actor: { type: 'simulator' },
    });
    expect(JSON.stringify(d.store.audit[0])).not.toContain('booking-api');
  });

  it('401 for a replayed nonce', async () => {
    const d = deps();
    const req = signed(validBody);
    expect((await handleIngest(req, d)).statusCode).toBe(202);
    expect((await handleIngest(req, d)).statusCode).toBe(401);
  });

  it('400 for invalid JSON and for schema violations (with issues for the authenticated sender)', async () => {
    expect((await handleIngest(signed('{not json'), deps())).statusCode).toBe(400);
    const bad = await handleIngest(
      signed(
        JSON.stringify({
          schemaVersion: 1,
          type: 'MonitoringAlert',
          source: 'SIMULATOR',
          id: 'x',
          occurredAt: 'now',
          data: {},
        }),
      ),
      deps(),
    );
    expect(bad.statusCode).toBe(400);
    expect((bad.body.issues as string[]).length).toBeGreaterThan(0);
    const unknownType = await handleIngest(
      signed(
        JSON.stringify({
          schemaVersion: 1,
          type: 'Payment',
          source: 'SIMULATOR',
          id: 'x',
          occurredAt: '2026-12-02T10:00:00.000Z',
          data: {},
        }),
      ),
      deps(),
    );
    expect(unknownType.statusCode).toBe(400);
  });

  it('409 when the app is not configured; 500 (retry) on other failures', async () => {
    const notConfigured = deps({
      ingest: vi.fn().mockRejectedValue(new AppError('PRECONDITION_FAILED', 'no config')),
    });
    expect((await handleIngest(signed(validBody), notConfigured)).statusCode).toBe(409);
    const failing = deps({ ingest: vi.fn().mockRejectedValue(new Error('storage down')), log: vi.fn() });
    expect(await handleIngest(signed(validBody), failing)).toEqual({
      statusCode: 500,
      body: { error: 'RETRY' },
    });
  });
});
