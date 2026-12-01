import { describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES, signPayload, verifyRequest } from '../../src/platform/ingestion/signature';

const SECRET = 'test-secret-not-real-0123456789abcdef';
const NOW = new Date('2026-12-02T10:00:00.000Z');
const ts = String(Math.floor(NOW.getTime() / 1000));
const NONCE = '6f1c2b1e-1111-4a2b-9c3d-000000000001';
const body = JSON.stringify({ hello: 'world' });

const headers = (over: Record<string, string | undefined> = {}) => {
  const base: Record<string, string | undefined> = {
    'x-ib-timestamp': ts,
    'x-ib-nonce': NONCE,
    'x-ib-signature': signPayload(SECRET, ts, NONCE, body),
    ...over,
  };
  // Forge delivers header values as arrays; undefined means "header absent".
  return Object.fromEntries(
    Object.entries(base)
      .filter((e): e is [string, string] => e[1] !== undefined)
      .map(([k, v]) => [k, [v]]),
  );
};

describe('ingestion signature verification (ADR-0006, threat model: spoofing/replay)', () => {
  it('accepts a correctly signed, fresh request', () => {
    expect(verifyRequest({ secret: SECRET, headers: headers(), rawBody: body, now: NOW })).toEqual({
      ok: true,
      nonce: NONCE,
    });
  });

  it('header names are case-insensitive', () => {
    const h = Object.fromEntries(Object.entries(headers()).map(([k, v]) => [k.toUpperCase(), v]));
    expect(verifyRequest({ secret: SECRET, headers: h, rawBody: body, now: NOW }).ok).toBe(true);
  });

  it('rejects a wrong signature, a tampered body, or a different secret with 401', () => {
    expect(
      verifyRequest({
        secret: SECRET,
        headers: headers({ 'x-ib-signature': 'sha256=' + '0'.repeat(64) }),
        rawBody: body,
        now: NOW,
      }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      verifyRequest({ secret: SECRET, headers: headers(), rawBody: body + ' ', now: NOW }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      verifyRequest({
        secret: 'other-secret-xxxxxxxxxxxxxxxxxxxxxxxx',
        headers: headers(),
        rawBody: body,
        now: NOW,
      }),
    ).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects malformed or missing headers with 401', () => {
    expect(
      verifyRequest({
        secret: SECRET,
        headers: headers({ 'x-ib-signature': undefined }),
        rawBody: body,
        now: NOW,
      }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      verifyRequest({
        secret: SECRET,
        headers: headers({ 'x-ib-signature': 'md5=abc' }),
        rawBody: body,
        now: NOW,
      }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      verifyRequest({ secret: SECRET, headers: headers({ 'x-ib-nonce': 'short' }), rawBody: body, now: NOW }),
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      verifyRequest({
        secret: SECRET,
        headers: headers({ 'x-ib-timestamp': 'yesterday' }),
        rawBody: body,
        now: NOW,
      }),
    ).toMatchObject({ ok: false, status: 401 });
  });

  it('rejects timestamps outside the 5-minute window (replay of old captures)', () => {
    const old = String(Number(ts) - 301);
    const h = headers({ 'x-ib-timestamp': old, 'x-ib-signature': signPayload(SECRET, old, NONCE, body) });
    expect(verifyRequest({ secret: SECRET, headers: h, rawBody: body, now: NOW })).toMatchObject({
      ok: false,
      status: 401,
      reason: expect.stringMatching(/window/),
    });
    const future = String(Number(ts) + 301);
    const f = headers({
      'x-ib-timestamp': future,
      'x-ib-signature': signPayload(SECRET, future, NONCE, body),
    });
    expect(verifyRequest({ secret: SECRET, headers: f, rawBody: body, now: NOW }).ok).toBe(false);
  });

  it('rejects oversized bodies with 413 before doing any crypto', () => {
    const big = 'x'.repeat(MAX_BODY_BYTES + 1);
    expect(verifyRequest({ secret: SECRET, headers: headers(), rawBody: big, now: NOW })).toMatchObject({
      ok: false,
      status: 413,
    });
  });

  it('fails closed with 503 when no secret is configured', () => {
    expect(verifyRequest({ secret: undefined, headers: headers(), rawBody: body, now: NOW })).toMatchObject({
      ok: false,
      status: 503,
    });
    expect(verifyRequest({ secret: 'short', headers: headers(), rawBody: body, now: NOW })).toMatchObject({
      ok: false,
      status: 503,
    });
  });
});
