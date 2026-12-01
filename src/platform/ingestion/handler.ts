/**
 * Platform-independent ingestion pipeline (ADR-0006). The Forge web trigger and the simulator contract test
 * both use it, so the tested behaviour is exactly the deployed behaviour.
 *   405 wrong method | 413 too large | 503 not configured | 401 bad auth or replayed nonce
 *   400 invalid JSON/schema | 202 accepted | 200 duplicate/ignored | 409 app not configured | 500 retry
 */
import { ingestionSchema, type IngestionEvent } from '../../contracts/ingestion';
import type { Clock, IdGenerator, KeyValueStore, TransactionalStore } from '../../shared/ports';
import { AppError } from '../../shared/result';
import { createAuditRecord } from '../audit/audit-record';
import { verifyRequest } from './signature';

export const NONCE_TTL_SECONDS = 24 * 3600;

export interface IngestRequest {
  method: string;
  headers: Record<string, string[] | string | undefined>;
  body: string;
}
export interface IngestResponse {
  statusCode: number;
  body: Record<string, unknown>;
}
export interface IngestDeps {
  secret: string | undefined;
  kv: KeyValueStore;
  store: TransactionalStore;
  clock: Clock;
  ids: IdGenerator;
  ingest: (event: IngestionEvent) => Promise<{ status: 'accepted' | 'duplicate' | 'ignored' }>;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

export async function handleIngest(req: IngestRequest, deps: IngestDeps): Promise<IngestResponse> {
  if (req.method.toUpperCase() !== 'POST') return { statusCode: 405, body: { error: 'METHOD_NOT_ALLOWED' } };
  const now = deps.clock.now();
  const verified = verifyRequest({ secret: deps.secret, headers: req.headers, rawBody: req.body ?? '', now });
  if (!verified.ok) {
    if (verified.status === 401) {
      // Security audit of failed authentication. No payload is stored.
      await deps.store
        .commit({
          audit: [
            createAuditRecord(
              {
                actor: { type: 'simulator' },
                action: 'ingest.authenticate',
                targetType: 'WebTrigger',
                targetId: 'ingest',
                outcome: 'DENIED',
                reasons: [verified.reason],
                correlationId: 'security:ingest',
              },
              deps.ids.next(),
              now,
            ),
          ],
        })
        .catch(() => undefined);
    }
    deps.log?.('ingest rejected', { code: String(verified.status), error: verified.reason });
    const error =
      verified.status === 413
        ? 'PAYLOAD_TOO_LARGE'
        : verified.status === 503
          ? 'NOT_CONFIGURED'
          : 'UNAUTHENTICATED';
    return { statusCode: verified.status, body: { error } };
  }

  // Replay protection: a nonce is accepted once, and only after the signature is valid.
  if (!(await deps.kv.setIfAbsent(`nonce:${verified.nonce}`, 1, { ttlSeconds: NONCE_TTL_SECONDS }))) {
    deps.log?.('ingest rejected', { code: '401', error: 'replayed nonce' });
    return { statusCode: 401, body: { error: 'UNAUTHENTICATED' } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(req.body);
  } catch {
    return { statusCode: 400, body: { error: 'VALIDATION_ERROR' } };
  }
  const event = ingestionSchema.safeParse(parsed);
  if (!event.success) {
    // The sender is authenticated, so returning the issues helps integrators.
    return {
      statusCode: 400,
      body: {
        error: 'VALIDATION_ERROR',
        issues: event.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`),
      },
    };
  }

  try {
    const result = await deps.ingest(event.data);
    deps.log?.('ingest processed', { eventType: event.data.type, outcome: result.status });
    return {
      statusCode: result.status === 'accepted' ? 202 : 200,
      body: { ...(result as Record<string, unknown>) },
    };
  } catch (err) {
    const code = err instanceof AppError ? err.code : 'INTERNAL';
    deps.log?.('ingest failed', {
      eventType: event.data.type,
      code,
      error:
        err instanceof AppError
          ? `${err.message} [${err.reasons.join('; ')}]`
          : err instanceof Error
            ? err.message
            : String(err),
    });
    if (code === 'PRECONDITION_FAILED') return { statusCode: 409, body: { error: 'NOT_CONFIGURED' } };
    return { statusCode: 500, body: { error: 'RETRY' } };
  }
}
