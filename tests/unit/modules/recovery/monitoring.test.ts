import { describe, expect, it } from 'vitest';
import {
  SimulatedMonitoringProvider,
  simulatedMetrics,
  unit,
} from '../../../../src/integrations/simulated/monitoring-provider';
import {
  addSamples,
  aggregate,
  evaluateMonitor,
  evaluateSample,
  explainMonitor,
  markRestored,
  meets,
  planMonitor,
  type MetricSample,
  type RecoveryMonitor,
} from '../../../../src/modules/recovery/domain/monitoring';
import type { RecoveryPolicy } from '../../../../src/platform/configuration/schema';

const T0 = Date.parse('2026-12-07T10:00:00.000Z');
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const at = (min: number) => new Date(T0 + min * 60_000);

/** The request's Booking API example: error rate < 1 %, p95 < 300 ms, health checks pass, 5 minutes. */
const booking = (o: Partial<RecoveryPolicy> = {}): RecoveryPolicy => ({
  id: 'booking-api-recovery',
  name: 'Booking API recovery',
  serviceIds: ['booking-api'],
  isDefault: false,
  conditions: [
    { metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 1, regressionThreshold: 5 },
    { metric: 'latency_p95_ms', operator: 'LT', threshold: 300, regressionThreshold: 800 },
    { metric: 'synthetic_check_pass_pct', operator: 'GTE', threshold: 100 },
  ],
  healthyWindowMinutes: 5,
  minConsecutiveHealthy: 5,
  regressionConsecutive: 2,
  recoveryTimeoutMinutes: 30,
  postRestoreWatchMinutes: 30,
  maxSampleGapMinutes: 3,
  ...o,
});

const HEALTHY = { error_rate_5xx_pct: 0.3, latency_p95_ms: 190, synthetic_check_pass_pct: 100 };
const DEGRADED = { error_rate_5xx_pct: 2.1, latency_p95_ms: 420, synthetic_check_pass_pct: 100 };
const REGRESSION = { error_rate_5xx_pct: 9.5, latency_p95_ms: 1200, synthetic_check_pass_pct: 40 };

const sample = (min: number, metrics: MetricSample['metrics'], id = `s-${min}`): MetricSample => ({
  sampleId: id,
  serviceId: 'booking-api',
  observedAt: iso(min),
  metrics,
  sourceKind: 'SIMULATED',
  provider: 'test',
  receivedAt: iso(min),
});

const monitor = (policies: RecoveryPolicy[] = [booking()], services = ['booking-api']) =>
  planMonitor(policies, services, {
    configVersion: 3,
    startedAt: iso(0),
    notBefore: iso(0),
  }) as RecoveryMonitor;

const feed = (m: RecoveryMonitor, samples: MetricSample[], now = at(60)) => addSamples(m, samples, now);
const svc = (m: RecoveryMonitor) => m.services[0]!;

describe('Recovery Verification Engine: sample evaluation', () => {
  it('compares with every operator', () => {
    expect([meets('LT', 1, 2), meets('LTE', 2, 2), meets('GT', 3, 2), meets('GTE', 2, 2)]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect([meets('LT', 2, 2), meets('LTE', 3, 2), meets('GT', 2, 2), meets('GTE', 1, 2)]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('classifies HEALTHY, UNHEALTHY, REGRESSION and UNKNOWN (missing evidence is never healthy)', () => {
    const p = booking();
    expect(evaluateSample(p, sample(1, HEALTHY)).verdict).toBe('HEALTHY');
    expect(evaluateSample(p, sample(1, DEGRADED)).verdict).toBe('UNHEALTHY');
    expect(evaluateSample(p, sample(1, REGRESSION)).verdict).toBe('REGRESSION');
    const missing = evaluateSample(p, sample(1, { error_rate_5xx_pct: 0.1, latency_p95_ms: 100 }));
    expect(missing.verdict).toBe('UNKNOWN');
    expect(missing.conditions.find((c) => c.metric === 'synthetic_check_pass_pct')).toMatchObject({
      value: null,
      outcome: 'UNKNOWN',
    });
    // A condition without a regression threshold can be unhealthy but never a regression.
    expect(evaluateSample(p, sample(1, { ...HEALTHY, synthetic_check_pass_pct: 0 })).verdict).toBe(
      'UNHEALTHY',
    );
    // Non-finite values are treated as missing.
    expect(evaluateSample(p, sample(1, { ...HEALTHY, latency_p95_ms: Number.NaN })).verdict).toBe('UNKNOWN');
  });
});

describe('Recovery Verification Engine: decisions', () => {
  it('RECOVERED needs the minimum healthy samples AND the full healthy window', () => {
    // 5 samples over 4 minutes: enough samples, window not yet covered.
    let r = feed(
      monitor(),
      [1, 2, 3, 4, 5].map((m) => sample(m, HEALTHY)),
      at(5),
    );
    expect(svc(r.monitor)).toMatchObject({ status: 'MONITORING', streak: { count: 5, spanMinutes: 4 } });
    expect(r.monitor.status).toBe('MONITORING');
    r = feed(r.monitor, [sample(6, HEALTHY)], at(6));
    expect(svc(r.monitor)).toMatchObject({ status: 'RECOVERED', decidedAt: iso(6) });
    expect(r.monitor.status).toBe('RECOVERED');
    expect(svc(r.monitor).reasons[0]).toContain("Recovered under policy 'booking-api-recovery'");
  });

  it('an unhealthy or UNKNOWN sample resets the healthy streak', () => {
    const r = feed(
      monitor(),
      [
        sample(1, HEALTHY),
        sample(2, HEALTHY),
        sample(3, DEGRADED),
        sample(4, HEALTHY),
        sample(5, { error_rate_5xx_pct: 0.1 }),
        sample(6, HEALTHY),
      ],
      at(6),
    );
    expect(svc(r.monitor)).toMatchObject({ status: 'MONITORING', streak: { count: 1 } });
    expect(svc(r.monitor).reasons[0]).toContain('1/5 consecutive healthy samples');
  });

  it('a gap larger than maxSampleGapMinutes breaks the streak (missing data is not healthy)', () => {
    const r = feed(
      monitor(),
      [1, 2, 3, 8, 9, 10].map((m) => sample(m, HEALTHY)),
      at(10),
    );
    expect(svc(r.monitor)).toMatchObject({ status: 'MONITORING', streak: { count: 3, spanMinutes: 2 } });
  });

  it('REGRESSED needs regressionConsecutive consecutive regression samples', () => {
    let r = feed(monitor(), [sample(1, REGRESSION), sample(2, HEALTHY), sample(3, REGRESSION)], at(3));
    expect(r.monitor.status).toBe('MONITORING');
    r = feed(r.monitor, [sample(4, REGRESSION)], at(4));
    expect(svc(r.monitor)).toMatchObject({ status: 'REGRESSED', decidedAt: iso(4) });
    expect(r.monitor.status).toBe('REGRESSED');
    expect(svc(r.monitor).reasons[0]).toMatch(/error_rate_5xx_pct 9.5 crossed regression threshold 5/);
  });

  it('a RECOVERED service still becomes REGRESSED on a later regression', () => {
    let r = feed(
      monitor(),
      [1, 2, 3, 4, 5, 6].map((m) => sample(m, HEALTHY)),
      at(6),
    );
    expect(r.monitor.status).toBe('RECOVERED');
    r = feed(r.monitor, [sample(7, DEGRADED)], at(7));
    expect(r.monitor.status).toBe('RECOVERED'); // unhealthy but below the regression threshold
    r = feed(r.monitor, [sample(8, REGRESSION), sample(9, REGRESSION)], at(9));
    expect(r.monitor.status).toBe('REGRESSED');
  });

  it('is deterministic: duplicates and arrival order do not change the decision', () => {
    const samples = [1, 2, 3, 4, 5, 6].map((m) => sample(m, HEALTHY));
    const inOrder = feed(monitor(), samples, at(6)).monitor;
    const reversed = feed(monitor(), [...samples].reverse(), at(6)).monitor;
    let piecewise = monitor();
    for (const s of [samples[3]!, samples[0]!, samples[5]!, samples[1]!, samples[4]!, samples[2]!]) {
      piecewise = feed(piecewise, [s], at(6)).monitor;
    }
    for (const m of [reversed, piecewise]) {
      expect(svc(m)).toMatchObject({ status: svc(inOrder).status, decidedAt: svc(inOrder).decidedAt });
      expect(svc(m).samples.map((s) => s.sampleId)).toEqual(svc(inOrder).samples.map((s) => s.sampleId));
    }
    const again = feed(inOrder, samples, at(6));
    expect(again.duplicates).toHaveLength(6);
    expect(again.accepted).toHaveLength(0);
  });

  it('ignores samples observed before the mitigation, in the future, or for unmonitored services', () => {
    const m = planMonitor([booking()], ['booking-api'], {
      configVersion: 1,
      startedAt: iso(0),
      notBefore: iso(2),
    }) as RecoveryMonitor;
    const r = addSamples(
      m,
      [
        sample(1, HEALTHY),
        sample(30, HEALTHY, 'future'),
        { ...sample(3, HEALTHY, 'other'), serviceId: 'auth-service' },
        { ...sample(3, HEALTHY, 'bad'), observedAt: 'not-a-date' },
        sample(3, HEALTHY),
      ],
      at(10),
    );
    expect(r.accepted).toEqual(['s-3']);
    expect(r.ignored.map((i) => i.reason)).toEqual([
      'Observed before the mitigation completed.',
      'Observed in the future (clock skew).',
      'No recovery policy monitors this service.',
      'Invalid timestamp.',
    ]);
  });

  it('RECOVERY_FAILED after the timeout; a recovery reached in time but reported late still counts', () => {
    const p = booking({ recoveryTimeoutMinutes: 10 });
    let m = evaluateMonitor(monitor([p]), at(11));
    expect(svc(m)).toMatchObject({ status: 'RECOVERY_FAILED', decidedAt: iso(10) });
    expect(svc(m).reasons[0]).toContain('Not recovered within 10 min');
    // Final: more samples are ignored for this round.
    expect(feed(m, [sample(5, HEALTHY)]).ignored[0]?.reason).toBe(
      'Monitoring already ended (RECOVERY_FAILED).',
    );

    const late = feed(
      monitor([p]),
      [1, 2, 3, 4, 5, 6].map((x) => sample(x, HEALTHY)),
      at(20),
    );
    expect(late.monitor.status).toBe('RECOVERED');

    // Healthy only after the deadline: not a recovery.
    m = feed(
      monitor([p]),
      [8, 9, 10, 11, 12, 13].map((x) => sample(x, HEALTHY)),
      at(13),
    ).monitor;
    expect(m.status).toBe('RECOVERY_FAILED');
  });

  it('keeps a bounded number of samples', () => {
    const many = Array.from({ length: 80 }, (_, i) => sample(i * 0.25, HEALTHY, `x-${i}`));
    const r = feed(
      monitor([booking({ recoveryTimeoutMinutes: 240, healthyWindowMinutes: 200 })]),
      many,
      at(30),
    );
    expect(svc(r.monitor).samples).toHaveLength(60);
  });
});

describe('Recovery Verification Engine: post-restoration watch', () => {
  const recovered = () =>
    feed(
      monitor(),
      [1, 2, 3, 4, 5, 6].map((m) => sample(m, HEALTHY)),
      at(6),
    ).monitor;

  it('after restoration only samples inside the watch window are evaluated', () => {
    const restored = markRestored(recovered(), at(10));
    expect(restored.restoredAt).toBe(iso(10));
    const r = feed(restored, [sample(8, REGRESSION), sample(50, REGRESSION)], at(50));
    expect(r.ignored.map((i) => i.reason)).toEqual([
      'Outside the post-restoration watch window.',
      'Outside the post-restoration watch window.',
    ]);
    expect(r.monitor.status).toBe('RECOVERED');
  });

  it('a regression inside the watch window flips the decision to REGRESSED', () => {
    const r = feed(
      markRestored(recovered(), at(10)),
      [sample(12, REGRESSION), sample(13, REGRESSION)],
      at(13),
    );
    expect(r.monitor.status).toBe('REGRESSED');
    expect(svc(r.monitor).decidedAt).toBe(iso(13));
  });
});

describe('Recovery Verification Engine: planning and aggregation', () => {
  it('uses the explicit policy, falls back to the default, and lists unmonitored services', () => {
    const fallback = booking({ id: 'std', serviceIds: [], isDefault: true });
    const m = planMonitor([booking(), fallback], ['booking-api', 'auth-service'], {
      configVersion: 1,
      startedAt: iso(0),
      notBefore: iso(0),
    }) as RecoveryMonitor;
    expect(m.services.map((s) => [s.serviceId, s.policy.id])).toEqual([
      ['booking-api', 'booking-api-recovery'],
      ['auth-service', 'std'],
    ]);
    const n = planMonitor([booking()], ['booking-api', 'auth-service'], {
      configVersion: 1,
      startedAt: iso(0),
      notBefore: iso(0),
    }) as RecoveryMonitor;
    expect(n.unmonitoredServiceIds).toEqual(['auth-service']);
    expect(explainMonitor(n).at(-1)).toBe('Not monitored by a policy: auth-service.');
    expect(
      planMonitor([], ['booking-api'], { configVersion: 1, startedAt: iso(0), notBefore: iso(0) }),
    ).toBeNull();
  });

  it('snapshots the policy so later configuration changes do not move the goalposts', () => {
    const policy = booking();
    const m = monitor([policy]);
    policy.conditions[0]!.threshold = 50;
    expect(svc(m).policy.conditions[0]!.threshold).toBe(1);
  });

  it('caps the number of monitored services per incident', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const m = planMonitor([booking({ serviceIds: [], isDefault: true })], ids, {
      configVersion: 1,
      startedAt: iso(0),
      notBefore: iso(0),
    }) as RecoveryMonitor;
    expect(m.services).toHaveLength(5);
    expect(m.unmonitoredServiceIds).toEqual(['f']);
  });

  it('aggregates: any regression wins, then any failure; recovered only when all services recovered', () => {
    expect(aggregate([{ status: 'RECOVERED' }, { status: 'REGRESSED' }, { status: 'RECOVERY_FAILED' }])).toBe(
      'REGRESSED',
    );
    expect(aggregate([{ status: 'RECOVERED' }, { status: 'RECOVERY_FAILED' }])).toBe('RECOVERY_FAILED');
    expect(aggregate([{ status: 'RECOVERED' }, { status: 'MONITORING' }])).toBe('MONITORING');
    expect(aggregate([{ status: 'RECOVERED' }, { status: 'RECOVERED' }])).toBe('RECOVERED');
    expect(aggregate([])).toBe('MONITORING');
  });
});

describe('SIMULATED monitoring provider', () => {
  const provider = (profile: 'RECOVERING' | 'REGRESSING' | 'NOT_RECOVERING') =>
    new SimulatedMonitoringProvider(async () => profile);

  it('is deterministic and idempotent (same sample ids and values on every collection)', async () => {
    const q = { serviceId: 'booking-api', from: at(0), to: at(6), anchor: at(0) };
    const a = await provider('RECOVERING').collect(q);
    const b = await provider('RECOVERING').collect(q);
    expect(a).toEqual(b);
    expect(a).toHaveLength(7);
    expect(a.every((s) => s.sourceKind === 'SIMULATED')).toBe(true);
    expect(unit('x')).toBe(unit('x'));
    expect(simulatedMetrics('booking-api', 'HEALTHY', 3)).toEqual(
      simulatedMetrics('booking-api', 'HEALTHY', 3),
    );
  });

  it.each([
    ['RECOVERING', 'RECOVERED'],
    ['REGRESSING', 'REGRESSED'],
    ['NOT_RECOVERING', 'MONITORING'],
  ] as const)('profile %s evaluated under the Booking API policy -> %s', async (profile, expected) => {
    const samples = await provider(profile).collect({
      serviceId: 'booking-api',
      from: at(0),
      to: at(8),
      anchor: at(0),
    });
    const r = addSamples(
      monitor(),
      samples.map((s) => ({ ...s, receivedAt: iso(8) })),
      at(8),
    );
    expect(r.monitor.status).toBe(expected);
  });

  it('never returns more than 60 samples per collection and nothing before the anchor', async () => {
    const s = await provider('RECOVERING').collect({
      serviceId: 'booking-api',
      from: at(-30),
      to: at(120),
      anchor: at(0),
    });
    expect(s).toHaveLength(60);
    expect(Date.parse(s[0]!.observedAt)).toBeGreaterThanOrEqual(T0);
  });
});
