/**
 * Reliability Impact Dashboard on data produced by the real services: a restored incident, a blocked release,
 * a demo-reset archive and Jira response tasks. Nothing is seeded into the metrics directly.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { toFilters, dashboardInput } from '../../src/contracts/dashboard';
import { createHarness, USERS as U, type Harness } from '../support/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});

const range = (extra: Record<string, unknown> = {}) =>
  toFilters(dashboardInput.parse({ from: '2026-12-01', to: '2026-12-31', ...extra }));

async function restoredIncident() {
  const id = await h.mitigatedIncident(); // detected at 10:00, triaged immediately, rollback approved and executed
  h.clock.advance(7 * 60_000);
  await h.recovery.collect(await h.actor(U.DEVOPS), id);
  let v = await h.incidents.get(await h.actor(U.DEV), id);
  await h.incidents.submitRecoveryCheck(await h.actor(U.DEV), id, v.incident.version, {
    checkId: 'SERVICE_OWNER_CONFIRMED:booking-api',
    outcome: 'PASSED',
    summary: 'ok',
  });
  await h.route(
    h.ev('QaResult', {
      suiteId: 'regression',
      kind: 'REGRESSION',
      passed: true,
      total: 1,
      failed: 0,
      incidentId: id,
    }),
  );
  v = await h.incidents.get(await h.actor(U.IC), id);
  await h.incidents.confirmRestoration(await h.actor(U.IC), id, v.incident.version);
  return id;
}

describe('Reliability Impact Dashboard', () => {
  it('computes MTTA, MTTR, recovery success, coordination and blocked releases from recorded data', async () => {
    await restoredIncident();
    const rm = await h.actor(U.RM);
    const r0 = await h.releases.create(rm, {
      name: 'Blocked release',
      description: 'no rollback plan',
      serviceIds: ['booking-api'],
      jiraIssueKeys: [],
      tags: [],
      changeProfile: {
        complexity: 'LOW',
        hasDbMigration: false,
        dbMigrationReversible: null,
        requiredQaSuites: [],
      },
      plannedStart: null,
    });
    await h.releases.submitForAssessment(rm, r0.release.id, r0.release.version);

    const d = await h.reporting.dashboard(await h.actor(U.VIEWER), range());
    expect(d.incidents).toMatchObject({ total: 1, open: 1, p1p2: 1 }); // RESTORED is not CLOSED yet
    expect(d.mtta).toMatchObject({ value: 0, n: 1 });
    // Detected 10:00; rollback recorded at +5 min; restored after the 7-minute healthy watch: 12 minutes.
    expect(d.mttr).toMatchObject({ value: 12, n: 1 });
    expect(d.recoverySuccessRate).toMatchObject({ value: 100, n: 1 });
    expect(d.releasesBlockedByPolicy).toMatchObject({ blocked: 1, assessed: 1 });
    expect(d.releasesBlockedByPolicy.topBlockingGates.length).toBeGreaterThan(0);
    expect(d.changeFailureRate.n).toBe(1);
    expect(d.crossTeam.tasks).toBeGreaterThan(0);
    expect(d.dataOrigin).toMatchObject({ simulatedIncidents: 1, containsSimulatedData: true });
    expect(d.truncated).toBe(false);

    // Out-of-range and filtered views.
    expect(
      (await h.reporting.dashboard(await h.actor(U.VIEWER), range({ from: '2027-01-01', to: '2027-01-31' })))
        .incidents.total,
    ).toBe(0);
    expect(
      (await h.reporting.dashboard(await h.actor(U.VIEWER), range({ origin: 'NOT_SIMULATED' }))).mttr,
    ).toMatchObject({
      value: null,
      n: 0,
    });
    expect(
      (await h.reporting.dashboard(await h.actor(U.VIEWER), range({ serviceId: 'auth-service' }))).incidents
        .total,
    ).toBe(0);
  });

  it('demo-reset archives are counted as incidents but never as resolved', async () => {
    await h.demo.runScenario(await h.actor(U.ADMIN), 'dependency-outage');
    await h.demo.reset(await h.actor(U.ADMIN));
    const d = await h.reporting.dashboard(await h.actor(U.IC), range());
    expect(d.incidents).toMatchObject({ total: 1, open: 0, archivedByDemoReset: 1 });
    expect(d.mttr).toMatchObject({ value: null, n: 0 });
  });

  it('is refused without an IncidentBridge role and validates the range', async () => {
    await expect(h.reporting.dashboard(await h.actor(U.STRANGER), range())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      h.reporting.dashboard(await h.actor(U.IC), {
        ...range(),
        from: '2026-12-31T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
