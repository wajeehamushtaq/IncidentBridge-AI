/**
 * Demo scenarios A, B and C end to end, through the same pipeline as signed webhooks (DemoService.runScenario ->
 * ingestion router -> incident, correlation, orchestration, mitigation, recovery engine, context graph).
 * Covers E2E flows 1, 2, 3 and 4, plus the duplicate-run guard and the one-click reset.
 * Everything is simulated and labelled; no live monitoring or CI/CD system is involved.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { runAgentAction } from '../../src/agents/actions';
import { createHarness, USERS as U, type Harness } from '../support/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({
    // Service ownership is configuration: the owner confirms recovery of their service.
    tweak: (c) => {
      c.services = c.services.map((s) => (s.id === 'payment-api' ? { ...s, ownerAccountIds: ['dev-1'] } : s));
    },
  });
});

const admin = () => h.actor(U.ADMIN);
const get = async (id: string) => (await h.incidents.get(await h.actor(U.IC), id)).incident;

async function run(scenario: Parameters<Harness['demo']['runScenario']>[1]) {
  const r = await h.demo.runScenario(await admin(), scenario);
  await h.drain();
  expect(r.incidentIds).toHaveLength(1);
  return r.incidentIds[0]!;
}

/** Triage -> investigate -> propose -> approve by two policy roles -> execute. */
async function mitigate(
  id: string,
  type: 'ROLLBACK' | 'FEATURE_DISABLE' | 'FORWARD_FIX',
  description: string,
) {
  let v = await h.incidents.get(await h.actor(U.IC), id);
  v = await h.incidents.triage(await h.actor(U.IC), id, v.incident.version, v.incident.severity, U.IC);
  await h.drain();
  v = await h.incidents.startInvestigation(await h.actor(U.IC), id, v.incident.version);
  const m = await h.mitigations.propose(await h.actor(U.DEVOPS), {
    incidentId: id,
    type,
    description,
    riskNote: '',
    evidenceRefs: [],
  });
  return { m, v };
}

async function approveAndExecute(m: Awaited<ReturnType<typeof mitigate>>['m']) {
  let p = await h.mitigations.approve(await h.actor(U.RM), m.proposal.id, m.proposal.version);
  if (p.remainingRoles.length)
    p = await h.mitigations.approve(await h.actor(U.IC), p.proposal.id, p.proposal.version);
  expect(p.proposal.status).toBe('APPROVED');
  p = await h.mitigations.startExecution(await h.actor(U.DEVOPS), p.proposal.id, p.proposal.version);
  h.clock.advance(60_000);
  await h.mitigations.recordExecution(
    await h.actor(U.DEVOPS),
    p.proposal.id,
    p.proposal.version,
    'SUCCESS',
    'Done',
  );
  await h.drain();
}

async function ownerConfirms(id: string, serviceId: string) {
  const v = await h.incidents.get(await h.actor(U.DEV), id);
  await h.incidents.submitRecoveryCheck(await h.actor(U.DEV), id, v.incident.version, {
    checkId: `SERVICE_OWNER_CONFIRMED:${serviceId}`,
    outcome: 'PASSED',
    summary: 'Service healthy from the owner side',
  });
}

describe('E2E 1 + 4: Scenario A, deployment regression -> rollback approval -> recovery -> resolution', () => {
  it('runs the whole lifecycle; unauthorized and self approvals are refused and audited', async () => {
    const id = await run('deployment-regression');
    let inc = await get(id);
    expect(inc).toMatchObject({
      classification: 'DEPLOYMENT_CORRELATED',
      severity: 'P1',
      status: 'DETECTED',
    });
    expect(inc.suspectedCauses[0]).toMatchObject({ type: 'DEPLOYMENT', status: 'HYPOTHESIS' });

    // The context graph shows the change contents of the simulated deployment, labelled SIMULATED.
    const g = await h.context.forIncident(await h.actor(U.VIEWER), id);
    expect(g.edges.find((e) => e.to === 'pr:PR-118')).toMatchObject({ basis: 'SIMULATED' });
    expect(g.answers.relatedChanges[0]).toMatchObject({ status: 'HYPOTHESIS' });

    const { m } = await mitigate(id, 'ROLLBACK', 'Roll back Booking API to 2.3.9');
    // E2E 4: a developer (not an approver role), a viewer and the proposer cannot approve.
    for (const who of [U.DEV, U.VIEWER, U.DEVOPS]) {
      await expect(
        h.mitigations.approve(await h.actor(who), m.proposal.id, m.proposal.version),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    const denied = [...h.inner.audit].filter(
      (a) => a.action === 'mitigation.approve' && a.outcome === 'DENIED',
    );
    expect(denied).toHaveLength(3);
    // Execution before approval is refused by the workflow.
    await expect(
      h.mitigations.startExecution(await h.actor(U.DEVOPS), m.proposal.id, m.proposal.version),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/PRECONDITION_FAILED|INVALID_TRANSITION|CONFLICT/),
    });

    await approveAndExecute((await h.mitigations.listForIncident(await h.actor(U.IC), id))[0]!);
    inc = await get(id);
    expect(inc.status).toBe('VERIFYING');
    expect(inc.recovery?.monitor?.status).toBe('MONITORING');

    // Simulated telemetry (RECOVERING profile): healthy after the 5-minute window of booking-api-recovery.
    h.clock.advance(7 * 60_000);
    expect(await h.recovery.collect(await h.actor(U.DEVOPS), id)).toMatchObject({ status: 'RECOVERED' });
    await ownerConfirms(id, 'booking-api');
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
    inc = await get(id);
    expect(inc.recovery?.status).toBe('READY');
    // Restoration is a human decision of the incident commander only.
    await expect(
      h.incidents.confirmRestoration(await h.actor(U.DEVOPS), id, inc.version),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const v = await h.incidents.confirmRestoration(await h.actor(U.IC), id, inc.version);
    expect(v.incident.status).toBe('RESTORED');
    expect(v.incident.restoredAt).toBeTruthy();
  });
});

describe('E2E 2: Scenario B, database migration -> investigation -> release gate', () => {
  it('shows the irreversible migration, warns against reverting the schema, and the next migration release is gated', async () => {
    const id = await run('database-migration-failure');
    const inc = await get(id);
    expect(inc.classification).toBe('DEPLOYMENT_CORRELATED');
    expect(inc.evidence.map((e) => e.kind)).toEqual(expect.arrayContaining(['LOG_EXCERPT', 'METRIC']));

    const g = await h.context.forIncident(await h.actor(U.IC), id);
    const migration = g.nodes.find((n) => n.type === 'MIGRATION');
    expect(migration).toBeDefined();
    expect(JSON.stringify(migration!.attributes)).toMatch(/reversible.*(false|No)/i);
    expect(g.edges.find((e) => e.relation === 'RUNS_MIGRATION')).toMatchObject({ basis: 'SIMULATED' });

    // Investigation through the agent: the migration warning is part of the next steps; nothing is executed.
    await mitigate(id, 'FORWARD_FIX', 'Throttle the reporting query; plan an online index build');
    const rc = (await runAgentAction('explain-root-cause', { incidentId: id }, U.DEV, h.agentServices)) as {
      data: { hypotheses: { type: string; nextDiagnosticSteps: string[] }[] };
    };
    const dep = rc.data.hypotheses.find((x) => x.type === 'DEPLOYMENT')!;
    expect(dep.nextDiagnosticSteps.join(' ')).toMatch(
      /Do not run destructive or schema-reverting operations/,
    );

    // Release gate: the next booking-api release with a DB migration needs a load test.
    const rm = await h.actor(U.RM);
    let r = await h.releases.create(rm, {
      name: 'Booking API 2.5.1 online index',
      description: 'Rebuild the index concurrently',
      serviceIds: ['booking-api'],
      jiraIssueKeys: [],
      tags: ['db-connection'],
      changeProfile: {
        complexity: 'MEDIUM',
        hasDbMigration: true,
        dbMigrationReversible: false,
        requiredQaSuites: [],
      },
      plannedStart: null,
    });
    r = await h.releases.addEvidence(rm, r.release.id, r.release.version, {
      kind: 'ROLLBACK_PLAN',
      outcome: 'PASSED',
      summary: 'Index can be dropped',
    });
    r = await h.releases.submitForAssessment(rm, r.release.id, r.release.version);
    expect(r.release.status).toBe('BLOCKED');
    const gate = r.release.assessment!.gateResults.find((x) => x.gateId === 'g1-load-test-for-db-migration');
    expect(gate).toMatchObject({ mandatory: true });
    expect(['FAIL', 'UNKNOWN']).toContain(gate!.status);
    const qa = await h.actor(U.QA);
    r = await h.releases.addEvidence(qa, r.release.id, r.release.version, {
      kind: 'LOAD_TEST',
      outcome: 'PASSED',
      summary: '2x peak for 30 min with the online index build',
    });
    expect(
      r.release.assessment!.gateResults.find((x) => x.gateId === 'g1-load-test-for-db-migration')?.status,
    ).toBe('PASS');
  });
});

describe('E2E 3: Scenario C, dependency outage -> graph -> coordination -> recovery', () => {
  it('classifies a third-party outage, shows impact and teams, coordinates tasks and verifies recovery', async () => {
    const id = await run('dependency-outage');
    let inc = await get(id);
    expect(inc).toMatchObject({ classification: 'THIRD_PARTY', severity: 'P1' });
    expect(inc.suspectedCauses.map((c) => c.type)).toEqual(['THIRD_PARTY']);
    expect(inc.evidence.find((e) => e.kind === 'VENDOR_STATUS')?.serviceId).toBe('payment-provider');

    const g = await h.context.forIncident(await h.actor(U.VIEWER), id);
    expect(g.nodes.find((n) => n.id === 'service:payment-provider')?.type).toBe('EXTERNAL_DEPENDENCY');
    expect(g.answers.downstreamServices).toEqual(['customer-portal']);
    expect(g.answers.relatedChanges).toEqual([]); // no deployment is blamed
    expect(g.answers.teamsToNotify).toEqual(expect.arrayContaining(['development']));

    const { m } = await mitigate(id, 'FEATURE_DISABLE', 'Route card payments to the fallback provider');
    const orchestration = await h.orchestration.listForIncident(await h.actor(U.IC), id);
    expect(new Set(orchestration.tasks.map((t) => t.teamId)).size).toBeGreaterThanOrEqual(3);
    expect(orchestration.tasks.every((t) => t.jiraIssueKey)).toBe(true);

    await approveAndExecute(m);
    inc = await get(id);
    expect(inc.recovery?.monitor?.services.map((s) => [s.serviceId, s.policy.id])).toEqual([
      ['payment-api', 'standard-recovery'],
    ]);
    h.clock.advance(5 * 60_000);
    expect(await h.recovery.collect(await h.actor(U.DEVOPS), id)).toMatchObject({ status: 'RECOVERED' });
    await ownerConfirms(id, 'payment-api');
    // P1 (tier-1 customer-facing error rate): the recovery requirements include a QA regression run.
    expect((await get(id)).recovery?.checks.map((c) => c.requirement)).toContain('QA_REGRESSION_PASSED');
    {
      await h.route(
        h.ev('QaResult', {
          suiteId: 'regression',
          kind: 'REGRESSION',
          passed: true,
          total: 12,
          failed: 0,
          incidentId: id,
        }),
      );
    }
    inc = await get(id);
    expect(inc.recovery?.status).toBe('READY');
    expect((await h.incidents.confirmRestoration(await h.actor(U.IC), id, inc.version)).incident.status).toBe(
      'RESTORED',
    );
  });
});

describe('demo runs: duplicate prevention, reset and repeatability', () => {
  it('refuses a second run while the first is open, archives on reset (audited, nothing deleted), then runs again', async () => {
    const first = await run('deployment-regression');
    await expect(h.demo.runScenario(await admin(), 'deployment-regression')).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect([...h.inner.audit].at(-1)).toMatchObject({ action: 'demo.runScenario', outcome: 'DENIED' });
    // Other scenarios are independent.
    await run('dependency-outage');

    const listed = await h.demo.listScenarios(await admin());
    expect(listed.scenarios.map((s) => s.label)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    expect(listed.scenarios[0]).toMatchObject({ lastRun: { open: [first] } });
    expect(listed.scenarios.every((s) => s.description && s.expected.length > 0)).toBe(true);

    await h.demo.setTelemetryProfile(await admin(), 'booking-api', 'REGRESSING');
    const auditBefore = h.inner.audit.length;
    const reset = await h.demo.reset(await admin());
    expect(reset.archived.sort()).toEqual([first, expect.any(String)].sort());
    expect(reset.failed).toEqual([]);
    expect(h.inner.audit.length).toBe(auditBefore + 3); // demo.reset + one archive per incident
    const archived = await get(first);
    expect(archived.status).toBe('CLOSED');
    expect(archived.restoredAt ?? null).toBeNull(); // closed without restoration: never counted as resolved
    expect(archived.demoArchived).toMatchObject({ by: U.ADMIN });
    expect(h.eventsOf('IncidentClosed').length).toBeGreaterThanOrEqual(2);
    expect(
      (await h.demo.getTelemetryProfiles(await admin())).profiles.every((p) => p.profile === 'RECOVERING'),
    ).toBe(true);

    // Repeatable: a new run creates a new incident.
    const second = await run('deployment-regression');
    expect(second).not.toBe(first);
  });

  it('reset and archive are admin-only and never touch incidents that were not created by a demo run', async () => {
    await expect(h.demo.reset(await h.actor(U.IC))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const real = await h.incidents.declare(await h.actor(U.IC), {
      title: 'Real incident',
      description: 'Declared by a person',
      serviceIds: ['auth-service'],
      severity: 'P3',
    });
    await expect(h.incidents.archiveSimulated(await admin(), real.incident.id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await h.demo.reset(await admin());
    expect((await get(real.incident.id)).status).not.toBe('CLOSED');
  });
});
