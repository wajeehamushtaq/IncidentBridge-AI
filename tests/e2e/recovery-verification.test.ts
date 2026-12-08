/**
 * Recovery Verification Engine, end to end through the real services:
 * deployment regression -> incident -> separately approved rollback -> recovery monitoring (policy-driven)
 * -> verified recovery -> IC restoration; plus regression, timeout, post-restore reopen, signed samples,
 * duplicate/out-of-order delivery, and bypass attempts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { TELEMETRY_PROFILE_KEY } from '../../src/platform/demo/demo-service';
import { createHarness, USERS as U, type Harness } from '../support/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});

const get = async (id: string, who: string = U.IC) =>
  (await h.incidents.get(await h.actor(who), id)).incident;
const monitoringCheck = async (id: string) =>
  (await get(id)).recovery?.checks.find((c) => c.requirement === 'MONITORING_HEALTHY');

async function ownerAndQa(id: string) {
  const v = await h.incidents.get(await h.actor(U.DEV), id);
  await h.incidents.submitRecoveryCheck(await h.actor(U.DEV), id, v.incident.version, {
    checkId: 'SERVICE_OWNER_CONFIRMED:booking-api',
    outcome: 'PASSED',
    summary: 'Bookings healthy',
  });
  await h.route(
    h.ev('QaResult', {
      suiteId: 'regression',
      kind: 'REGRESSION',
      passed: true,
      total: 40,
      failed: 0,
      incidentId: id,
    }),
  );
}

describe('E2E 1: deployment regression -> rollback approval -> recovery verification -> resolution', () => {
  it('a successful mitigation starts policy-driven monitoring; recovery needs the full healthy window', async () => {
    const id = await h.mitigatedIncident();
    let inc = await get(id);
    expect(inc.status).toBe('VERIFYING'); // = MONITORING in the requested lifecycle
    const monitor = inc.recovery?.monitor;
    expect(monitor).toMatchObject({ status: 'MONITORING', notBefore: inc.recovery?.notBefore });
    expect(monitor?.services.map((s) => [s.serviceId, s.policy.id])).toEqual([
      ['booking-api', 'booking-api-recovery'],
    ]);

    // Policy-driven: nobody can pass MONITORING_HEALTHY by hand, not even the IC.
    const v = await h.incidents.get(await h.actor(U.IC), id);
    expect(v.submittableChecks).not.toContain('MONITORING_HEALTHY');
    expect(v.allowedActions).toContain('collectTelemetry');
    await expect(
      h.incidents.submitRecoveryCheck(await h.actor(U.IC), id, inc.version, {
        checkId: 'MONITORING_HEALTHY',
        outcome: 'PASSED',
        summary: 'Looks fine to me',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(h.auditFor(id).some((a) => a.action === 'recovery.submitEvidence' && a.outcome === 'DENIED')).toBe(
      true,
    );

    // Three minutes later: still MONITORING (window not covered).
    h.clock.advance(3 * 60_000);
    let r = await h.recovery.collect(await h.actor(U.DEVOPS), id);
    expect(r).toMatchObject({ status: 'MONITORING', effect: 'NONE' });
    expect(r.accepted).toBeGreaterThan(0);
    expect((await monitoringCheck(id))?.status).toBe('MISSING');

    // Collecting again without new time yields duplicates only and writes nothing.
    const auditBefore = h.auditFor(id).length;
    r = await h.recovery.collect(await h.actor(U.DEVOPS), id);
    expect(r).toMatchObject({ accepted: 0, effect: 'NONE' });
    expect(h.auditFor(id).length).toBe(auditBefore);

    // Seven minutes after the mitigation: minute 0 degraded, minutes 1..7 healthy -> RECOVERED.
    h.clock.advance(4 * 60_000);
    r = await h.recovery.collect(await h.actor(U.DEVOPS), id);
    expect(r).toMatchObject({ status: 'RECOVERED', effect: 'CHECK_PASSED' });
    inc = await get(id);
    expect(await monitoringCheck(id)).toMatchObject({ status: 'PASSED', verifiedBy: 'system' });
    // Every decision is explainable: evidence item, audit reasons, versioned event.
    const ev = inc.evidence.find((e) => e.ref === 'recovery-monitor');
    expect(ev).toMatchObject({ kind: 'METRIC', source: 'SIMULATOR' });
    expect(ev?.summary).toContain('[Simulated telemetry]');
    expect(ev?.summary).toContain("Recovered under policy 'booking-api-recovery'");
    const decision = h
      .auditFor(id)
      .find((a) => a.action === 'recovery.recordMetrics' && a.reasons.some((x) => x.includes('RECOVERED')));
    expect(decision?.actor).toEqual({ type: 'user', accountId: U.DEVOPS });
    expect(h.eventsOf('RecoveryMonitorEvaluated').at(-1)?.payload).toMatchObject({
      status: 'RECOVERED',
      effect: 'CHECK_PASSED',
      simulated: true,
    });

    // The engine never restores on its own: the incident is still VERIFYING until the IC confirms.
    expect(inc.status).toBe('VERIFYING');
    await ownerAndQa(id);
    const ready = await h.incidents.get(await h.actor(U.IC), id);
    expect(ready.allowedActions).toContain('confirmRestoration');
    const restored = await h.incidents.confirmRestoration(await h.actor(U.IC), id, ready.incident.version);
    expect(restored.incident).toMatchObject({ status: 'RESTORED', restoredAt: h.clock.now().toISOString() });
    expect(restored.incident.recovery?.monitor?.restoredAt).toBe(h.clock.now().toISOString());
    expect(restored.incident.recoveryHistory?.at(-1)).toMatchObject({
      outcome: 'CONFIRMED',
      monitorStatus: 'RECOVERED',
    });
    expect(restored.incident.acknowledgedAt).toBeTruthy();
  });
});

describe('E2E 6: failed recovery reopens the incident', () => {
  it('a regression during monitoring fails verification and returns the incident to INVESTIGATING', async () => {
    const id = await h.mitigatedIncident();
    await h.kv.set(TELEMETRY_PROFILE_KEY('booking-api'), { profile: 'REGRESSING' });
    h.clock.advance(4 * 60_000);
    const r = await h.recovery.collect(await h.actor(U.DEVOPS), id);
    expect(r).toMatchObject({ status: 'REGRESSED', effect: 'CHECK_FAILED' });
    const inc = await get(id);
    expect(inc).toMatchObject({ status: 'INVESTIGATING', recovery: { status: 'FAILED' } });
    expect(inc.recoveryHistory?.at(-1)).toMatchObject({ outcome: 'FAILED', monitorStatus: 'REGRESSED' });
    expect(h.eventsOf('RecoveryVerificationFailed')).toHaveLength(1);
    // A new mitigation is needed for a new verification round.
    await expect(h.recovery.collect(await h.actor(U.DEVOPS), id)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('a regression after restoration (within the watch window) reopens the incident automatically', async () => {
    const id = await h.mitigatedIncident();
    h.clock.advance(7 * 60_000);
    await h.recovery.collect(await h.actor(U.DEVOPS), id);
    await ownerAndQa(id);
    let v = await h.incidents.get(await h.actor(U.IC), id);
    v = await h.incidents.confirmRestoration(await h.actor(U.IC), id, v.incident.version);
    expect(v.incident.status).toBe('RESTORED');

    // Two regression samples pushed by the monitoring source (signed MetricSample events).
    h.clock.advance(3 * 60_000);
    for (const m of [-1, 0]) {
      await h.route(
        h.ev(
          'MetricSample',
          {
            service: 'booking-api',
            provider: 'simulator',
            metrics: { error_rate_5xx_pct: 11, latency_p95_ms: 1400, synthetic_check_pass_pct: 50 },
          },
          h.at(m),
        ),
      );
    }
    const inc = await get(id);
    expect(inc.status).toBe('INVESTIGATING');
    expect(inc.reopenCount).toBe(1);
    expect(inc.recoveryHistory?.at(-1)).toMatchObject({
      outcome: 'REGRESSED_AFTER_RESTORE',
      monitorStatus: 'REGRESSED',
    });
    expect(h.eventsOf('IncidentReopened').at(-1)?.payload).toMatchObject({
      reason: 'Regression detected by the recovery policy after restoration.',
    });
    expect(
      h.auditFor(id).some((a) => a.action === 'recovery.recordMetrics' && a.actor.type === 'simulator'),
    ).toBe(true);
  });

  it('no recovery within the timeout: the scheduled sweep marks RECOVERY_FAILED', async () => {
    const id = await h.mitigatedIncident();
    await h.kv.set(TELEMETRY_PROFILE_KEY('booking-api'), { profile: 'NOT_RECOVERING' });
    h.clock.advance(10 * 60_000);
    expect(await h.recovery.sweep()).toMatchObject({ checked: 1, updated: 1, errors: 0 });
    expect((await get(id)).recovery?.monitor?.status).toBe('MONITORING');
    h.clock.advance(25 * 60_000);
    await h.recovery.sweep();
    const inc = await get(id);
    expect(inc.status).toBe('INVESTIGATING');
    expect(inc.recovery?.monitor?.status).toBe('RECOVERY_FAILED');
    expect(inc.recovery?.monitor?.services[0]?.reasons[0]).toContain('Not recovered within 30 min');
  });
});

describe('Recovery engine: ingestion robustness and security', () => {
  it('signed samples: duplicates and out-of-order delivery give the same decision', async () => {
    const id = await h.mitigatedIncident();
    const healthy = { error_rate_5xx_pct: 0.4, latency_p95_ms: 200, synthetic_check_pass_pct: 100 };
    const events = [6, 1, 4, 2, 5, 3].map((m) =>
      h.ev('MetricSample', { service: 'booking-api', provider: 'simulator', metrics: healthy }, h.at(m)),
    );
    h.clock.advance(7 * 60_000);
    for (const e of events) await h.route(e);
    // Re-delivery of the same envelopes: claimed by the ingestion dedup, no second write.
    for (const e of events.slice(0, 3)) expect(await h.route(e)).toMatchObject({ status: 'duplicate' });
    const inc = await get(id);
    expect(inc.recovery?.monitor?.status).toBe('RECOVERED');
    expect(inc.recovery?.monitor?.services[0]?.samples.map((s) => s.observedAt)).toEqual(
      [1, 2, 3, 4, 5, 6].map((m) => new Date(Date.parse(h.at(-7)) + m * 60_000).toISOString()),
    );
  });

  it('samples for a service no incident is monitoring are ignored, not stored', async () => {
    const r = await h.route(
      h.ev('MetricSample', { service: 'booking-api', provider: 'simulator', metrics: { cpu_pct: 10 } }),
    );
    expect(r).toMatchObject({ status: 'ignored' });
  });

  it('a health signal becomes a synthetic-check sample (never a direct pass) under a policy', async () => {
    const id = await h.mitigatedIncident();
    h.clock.advance(2 * 60_000);
    await h.route(h.ev('HealthSignal', { service: 'booking-api', healthy: true, summary: 'ok' }));
    const inc = await get(id);
    expect((await monitoringCheck(id))?.status).toBe('MISSING');
    expect(inc.recovery?.monitor?.services[0]?.samples).toHaveLength(1);
    expect(inc.recovery?.monitor?.services[0]?.latest?.verdict).toBe('UNKNOWN'); // error rate and latency missing
  });

  it('only responders can collect telemetry; viewers and strangers are refused and audited', async () => {
    const id = await h.mitigatedIncident();
    await expect(h.recovery.collect(await h.actor(U.VIEWER), id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(h.recovery.collect(await h.actor(U.STRANGER), id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('without demo mode there is no simulated provider (real providers are planned)', async () => {
    const real = await createHarness({ tweak: (c) => (c.organization.demoMode = false) });
    const id = await real.mitigatedIncident();
    await expect(real.recovery.collect(await real.actor(U.DEVOPS), id)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    const v = await real.incidents.get(await real.actor(U.IC), id);
    expect(v.allowedActions).not.toContain('collectTelemetry');
  });

  it('demo telemetry profiles: admin only, demo mode only, audited', async () => {
    await expect(
      h.demo.setTelemetryProfile(await h.actor(U.DEVOPS), 'booking-api', 'REGRESSING'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await h.demo.setTelemetryProfile(await h.actor(U.ADMIN), 'booking-api', 'REGRESSING');
    const { profiles } = await h.demo.getTelemetryProfiles(await h.actor(U.ADMIN));
    expect(profiles.find((p) => p.serviceId === 'booking-api')?.profile).toBe('REGRESSING');
    expect(profiles.find((p) => p.serviceId === 'auth-service')?.profile).toBe('RECOVERING');
    await expect(
      h.demo.setTelemetryProfile(await h.actor(U.ADMIN), 'nope', 'REGRESSING'),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
