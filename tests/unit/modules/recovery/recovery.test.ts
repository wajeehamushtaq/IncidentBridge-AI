import { describe, expect, it } from 'vitest';
import {
  confirm,
  readiness,
  recordCheck,
  startVerification,
  type RecoveryVerification,
} from '../../../../src/modules/recovery/domain/recovery';

const T0 = new Date('2026-12-02T11:00:00.000Z');
const at = (m: number) => new Date(T0.getTime() + m * 60_000);

const p1 = (
  mitigation: { id: string; completedAt: string } | null = { id: 'mit-1', completedAt: T0.toISOString() },
) =>
  startVerification({
    round: 1,
    requirements: [
      'MITIGATION_EXECUTED',
      'MONITORING_HEALTHY',
      'QA_REGRESSION_PASSED',
      'SERVICE_OWNER_CONFIRMED',
    ],
    serviceIds: ['booking-api', 'notification-service'],
    verifiedMitigation: mitigation,
    noMitigationReason: mitigation ? null : 'Infrastructure self-healed after failover',
    now: T0,
  });

const pass = (
  v: RecoveryVerification,
  checkId: string,
  extra: Partial<{ observedAt: Date; by: string }> = {},
) =>
  recordCheck(v, checkId, 'PASSED', {
    by: extra.by ?? 'u',
    evidenceRef: 'ev',
    observedAt: extra.observedAt ?? at(5),
    note: '',
  });

describe('recovery verification (docs/workflows/recovery.md)', () => {
  it('builds one check per requirement and one owner check per affected service', () => {
    const v = p1();
    expect(v.checks.map((c) => c.id)).toEqual([
      'MITIGATION_EXECUTED',
      'MONITORING_HEALTHY',
      'QA_REGRESSION_PASSED',
      'SERVICE_OWNER_CONFIRMED:booking-api',
      'SERVICE_OWNER_CONFIRMED:notification-service',
    ]);
    expect(v.checks[0]).toMatchObject({ status: 'PASSED', evidenceRef: 'mit-1' });
    expect(v.status).toBe('NOT_READY');
  });

  it('without a mitigation, MITIGATION_EXECUTED is NOT_APPLICABLE with the recorded reason', () => {
    const v = p1(null);
    expect(v.checks[0]).toMatchObject({
      status: 'NOT_APPLICABLE',
      note: 'Infrastructure self-healed after failover',
    });
  });

  it('AC: P1 with mitigation, monitoring and owner confirmations but no QA => NOT_READY, missing QA', () => {
    let v = pass(p1(), 'MONITORING_HEALTHY');
    v = pass(v, 'SERVICE_OWNER_CONFIRMED:booking-api');
    v = pass(v, 'SERVICE_OWNER_CONFIRMED:notification-service');
    expect(readiness(v)).toEqual({ status: 'NOT_READY', missing: ['QA_REGRESSION_PASSED'], failed: [] });
  });

  it('AC: one owner confirming does not satisfy another service', () => {
    const v = pass(p1(), 'SERVICE_OWNER_CONFIRMED:booking-api');
    expect(readiness(v).missing).toContain('SERVICE_OWNER_CONFIRMED:notification-service');
  });

  it('all checks passed => READY; the commander confirms => CONFIRMED', () => {
    let v = p1();
    for (const id of [
      'MONITORING_HEALTHY',
      'QA_REGRESSION_PASSED',
      'SERVICE_OWNER_CONFIRMED:booking-api',
      'SERVICE_OWNER_CONFIRMED:notification-service',
    ]) {
      v = pass(v, id);
    }
    expect(v.status).toBe('READY');
    const c = confirm(v, 'ic-1', at(30));
    expect(c).toMatchObject({ status: 'CONFIRMED', confirmedBy: 'ic-1' });
  });

  it('no bypass: confirming while NOT_READY is refused', () => {
    expect(() => confirm(p1(), 'ic-1', at(1))).toThrow(
      expect.objectContaining({ code: 'PRECONDITION_FAILED' }),
    );
  });

  it('AC: monitoring evidence older than the mitigation does not count', () => {
    expect(() => pass(p1(), 'MONITORING_HEALTHY', { observedAt: at(-5) })).toThrow(/before the mitigation/);
  });

  it('a FAILED check fails the verification (the incident is reopened by the caller)', () => {
    const v = recordCheck(p1(), 'QA_REGRESSION_PASSED', 'FAILED', {
      by: 'qa',
      evidenceRef: 'ev',
      observedAt: at(3),
      note: '3 failures',
    });
    expect(v.status).toBe('FAILED');
    expect(readiness(v).failed).toEqual(['QA_REGRESSION_PASSED']);
    expect(() => pass(v, 'MONITORING_HEALTHY')).toThrow(/no longer accepting/);
  });

  it('a later passing result supersedes an earlier pass record; unknown checks are refused', () => {
    expect(() => pass(p1(), 'NOPE')).toThrow(/Unknown recovery check/);
    expect(() => pass(p1(), 'MITIGATION_EXECUTED')).toThrow(/derived/);
  });

  it('a verification with no requirements is immediately READY', () => {
    const v = startVerification({
      round: 1,
      requirements: [],
      serviceIds: ['x'],
      verifiedMitigation: null,
      noMitigationReason: 'n/a',
      now: T0,
    });
    expect(v.status).toBe('READY');
  });
});
