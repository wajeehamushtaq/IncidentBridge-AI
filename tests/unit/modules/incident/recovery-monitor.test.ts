/** Incident aggregate + Recovery Verification Engine: how a monitor decision changes the incident (pure). */
import { describe, expect, it } from 'vitest';
import {
  applyMonitor,
  assertManualMonitoringAllowed,
  confirmRestoration,
  createIncident,
  enterVerification,
  skipMitigation,
  startInvestigation,
  triage,
} from '../../../../src/modules/incident/domain/incident';
import type { Incident } from '../../../../src/modules/incident/domain/types';
import { addSamples, type RecoveryMonitor } from '../../../../src/modules/recovery/domain/monitoring';
import type { RecoveryPolicy } from '../../../../src/platform/configuration/schema';

const T0 = Date.parse('2026-12-07T10:00:00.000Z');
const at = (m: number) => new Date(T0 + m * 60_000);
const policy: RecoveryPolicy = {
  id: 'p',
  name: 'P',
  serviceIds: ['booking-api'],
  isDefault: false,
  conditions: [{ metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 1, regressionThreshold: 5 }],
  healthyWindowMinutes: 2,
  minConsecutiveHealthy: 3,
  regressionConsecutive: 1,
  recoveryTimeoutMinutes: 30,
  postRestoreWatchMinutes: 30,
  maxSampleGapMinutes: 3,
};

function investigating(): Incident {
  const i = createIncident(
    {
      title: 'Booking errors',
      description: '',
      severity: 'P3',
      serviceIds: ['booking-api'],
      affectedServiceIds: ['booking-api'],
      source: 'ALERT',
      dedupKey: null,
      detectedAt: at(-10).toISOString(),
      businessImpact: { tier: 1, customerFacing: true, note: '' },
    },
    { id: 'inc-1', actorId: 'u', now: at(-10) },
  );
  return startInvestigation(triage(i, { severity: 'P3', commanderId: 'ic', now: at(-9) }), at(-8));
}

const verifying = (policies: RecoveryPolicy[] = [policy]) =>
  skipMitigation(investigating(), 'Self-healed after failover', ['MONITORING_HEALTHY'], at(0), {
    policies,
    configVersion: 4,
  });

const sample = (m: number, v: number) => ({
  sampleId: `s${m}`,
  serviceId: 'booking-api',
  observedAt: at(m).toISOString(),
  metrics: { error_rate_5xx_pct: v },
  sourceKind: 'SIMULATED' as const,
  provider: 't',
  receivedAt: at(m).toISOString(),
});
const feed = (i: Incident, values: [number, number][], now: number): RecoveryMonitor =>
  addSamples(
    i.recovery!.monitor!,
    values.map(([m, v]) => sample(m, v)),
    at(now),
  ).monitor;
const decision = { evidenceRef: 'ev-1', note: 'policy decision' };

describe('incident + recovery monitor', () => {
  it('records acknowledgement once (MTTA) and creates a monitor snapshot when verification starts', () => {
    const i = verifying();
    expect(i.acknowledgedAt).toBe(at(-9).toISOString());
    expect(i.recovery?.monitor).toMatchObject({ configVersion: 4, status: 'MONITORING' });
    // No policy matches: no monitor, the check stays manual/signal-based.
    expect(verifying([]).recovery?.monitor).toBeNull();
  });

  it('enterVerification is only valid in VERIFYING', () => {
    expect(() =>
      enterVerification(investigating(), {
        requirements: [],
        verifiedMitigation: null,
        noMitigationReason: null,
        now: at(0),
      }),
    ).toThrow(/Verification starts in VERIFYING/);
  });

  it('manual PASS of MONITORING_HEALTHY is refused under a policy; FAIL is always allowed', () => {
    const i = verifying();
    expect(() => assertManualMonitoringAllowed(i, 'MONITORING_HEALTHY', 'PASSED')).toThrow(
      /decided by the recovery policy/,
    );
    expect(() => assertManualMonitoringAllowed(i, 'MONITORING_HEALTHY', 'FAILED')).not.toThrow();
    expect(() => assertManualMonitoringAllowed(verifying([]), 'MONITORING_HEALTHY', 'PASSED')).not.toThrow();
  });

  it('MONITORING keeps the check MISSING (effect NONE)', () => {
    const i = verifying();
    const r = applyMonitor(i, feed(i, [[1, 0.2]], 1), decision, at(1));
    expect(r.effect).toBe('NONE');
    expect(r.incident.recovery?.checks[0]?.status).toBe('MISSING');
  });

  it('RECOVERED passes the check (system) but does not restore the incident', () => {
    const i = verifying();
    const r = applyMonitor(
      i,
      feed(
        i,
        [
          [1, 0.2],
          [2, 0.3],
          [3, 0.1],
        ],
        3,
      ),
      decision,
      at(3),
    );
    expect(r.effect).toBe('CHECK_PASSED');
    expect(r.incident.status).toBe('VERIFYING');
    expect(r.incident.recovery).toMatchObject({ status: 'READY' });
    expect(r.incident.recovery?.checks[0]).toMatchObject({
      status: 'PASSED',
      verifiedBy: 'system',
      evidenceRef: 'ev-1',
    });
    // Applying the same decision again is a no-op.
    expect(applyMonitor(r.incident, r.incident.recovery!.monitor!, decision, at(4)).effect).toBe('NONE');

    // Restoration (IC, outside this module) marks the restoration and starts the watch window.
    const restored = confirmRestoration(r.incident, 'ic', at(5));
    expect(restored).toMatchObject({ status: 'RESTORED', restoredAt: at(5).toISOString() });
    expect(restored.recovery?.monitor?.restoredAt).toBe(at(5).toISOString());
    expect(restored.recoveryHistory).toEqual([
      expect.objectContaining({ outcome: 'CONFIRMED', monitorStatus: 'RECOVERED' }),
    ]);

    // Post-restore regression reopens the incident (system), keeping the monitor for explanation.
    const regressed = addSamples(restored.recovery!.monitor!, [sample(6, 9)], at(6)).monitor;
    const reopened = applyMonitor(restored, regressed, decision, at(6));
    expect(reopened.effect).toBe('REOPENED');
    expect(reopened.incident).toMatchObject({ status: 'INVESTIGATING', reopenCount: 1 });
    expect(reopened.incident.recovery?.monitor?.status).toBe('REGRESSED');
    expect(reopened.incident.recoveryHistory?.at(-1)?.outcome).toBe('REGRESSED_AFTER_RESTORE');
    // RESTORED but still recovered: nothing happens.
    expect(applyMonitor(restored, restored.recovery!.monitor!, decision, at(6)).effect).toBe('NONE');
  });

  it('REGRESSED fails the check and returns the incident to INVESTIGATING', () => {
    const i = verifying();
    const r = applyMonitor(i, feed(i, [[1, 7]], 1), decision, at(1));
    expect(r.effect).toBe('CHECK_FAILED');
    expect(r.incident).toMatchObject({ status: 'INVESTIGATING', recovery: { status: 'FAILED' } });
    expect(r.incident.recoveryHistory?.at(-1)).toMatchObject({
      outcome: 'FAILED',
      monitorStatus: 'REGRESSED',
    });
  });

  it('refuses to apply a monitor without a verification round', () => {
    expect(() => applyMonitor(investigating(), verifying().recovery!.monitor!, decision, at(1))).toThrow(
      /No recovery verification/,
    );
  });
});
