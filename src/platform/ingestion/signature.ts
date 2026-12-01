/**
 * HMAC-SHA256 request authentication for the ingestion web trigger (ADR-0006).
 * The platform does not authenticate web triggers, so every request must carry:
 *   X-IB-Timestamp: unix seconds (must be within ±300 s of now)
 *   X-IB-Nonce:     16–64 chars [A-Za-z0-9-] (claimed once, which gives replay protection)
 *   X-IB-Signature: sha256=<hex HMAC of `${timestamp}.${nonce}.${rawBody}`>
 * Pure: the nonce claim (storage) happens in the caller after a successful verification.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_BODY_BYTES = 64 * 1024;
export const WINDOW_SECONDS = 300;
const MIN_SECRET_LENGTH = 32;
const NONCE_RE = /^[A-Za-z0-9-]{16,64}$/;
const SIG_RE = /^sha256=([0-9a-f]{64})$/;

export type VerifyResult =
  { ok: true; nonce: string } | { ok: false; status: 401 | 413 | 503; reason: string };

export function signPayload(secret: string, timestamp: string, nonce: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${nonce}.${rawBody}`).digest('hex')}`;
}

function header(headers: Record<string, string[] | string | undefined>, name: string): string | undefined {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

export function verifyRequest(input: {
  secret: string | undefined;
  headers: Record<string, string[] | string | undefined>;
  rawBody: string;
  now: Date;
}): VerifyResult {
  if (!input.secret || input.secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, status: 503, reason: 'Ingestion is not configured.' };
  }
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_BODY_BYTES) {
    return { ok: false, status: 413, reason: 'Body too large.' };
  }
  const ts = header(input.headers, 'x-ib-timestamp');
  const nonce = header(input.headers, 'x-ib-nonce');
  const sig = header(input.headers, 'x-ib-signature');
  if (!ts || !/^\d{9,11}$/.test(ts) || !nonce || !NONCE_RE.test(nonce) || !sig) {
    return { ok: false, status: 401, reason: 'Missing or malformed authentication headers.' };
  }
  if (Math.abs(input.now.getTime() / 1000 - Number(ts)) > WINDOW_SECONDS) {
    return { ok: false, status: 401, reason: 'Timestamp outside the allowed window.' };
  }
  const match = SIG_RE.exec(sig);
  if (!match) return { ok: false, status: 401, reason: 'Unsupported signature format.' };
  const expected = Buffer.from(signPayload(input.secret, ts, nonce, input.rawBody).slice(7), 'hex');
  const given = Buffer.from(match[1] as string, 'hex');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, status: 401, reason: 'Invalid signature.' };
  }
  return { ok: true, nonce };
}
