/**
 * The product's core promise, end to end (PRD §2, Scenario 2 -> Scenario 1):
 * incident -> mitigation -> verified recovery -> postmortem -> history + prevention + policy proposal
 * -> the next release on the same service is blocked until prevention is complete and evidence exists.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ingestionSchema, type IngestionEvent } from '../../src/contracts/ingestion';
import {
  FakeJira,
  FixedClock,
  InMemoryJiraLookup,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { IncidentService } from '../../src/modules/incident/application/incident-service';
import { createIngestionRouter } from '../../src/modules/incident/application/ingestion-router';
import { LearningService } from '../../src/modules/learning/application/learning-service';
import { MitigationService } from '../../src/modules/mitigation/application/mitigation-service';
import { createDomainEventHandler } from '../../src/modules/orchestration/application/event-handlers';
import { OrchestrationService } from '../../src/modules/orchestration/application/orchestration-service';
import { ReleaseService } from '../../src/modules/release/application/release-service';
import { KvReliabilityHistory } from '../../src/modules/risk/application/history-store';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { AuditService } from '../../src/platform/audit/audit-service';
import { ChainedAuditStore } from '../../src/platform/audit/chain';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';

const ADMIN = 'admin-1';
const IC = 'ic-1';
const RM = 'rm-1';
const EM = 'em-1';
const DEVOPS = 'devops-1';
const DEV = 'dev-1'; // owner of booking-api
const QA = 'qa-1';
const VIEWER = 'viewer-1';

let clock: FixedClock;
let inner: InMemoryTransactionalStore;
let publisher: RecordingPublisher;
let jira: FakeJira;
let configSvc: ConfigurationService;
let incidents: IncidentService;
let mitigations: MitigationService;
let orchestration: OrchestrationService;
let learning: LearningService;
let releases: ReleaseService;
let audit: AuditService;
let route: ReturnType<typeof createIngestionRouter>;
let seq = 0;
const identity = { isJiraAdmin: async (id: string) => id === ADMIN };
const actor = (id: string) => resolveActor(id, configSvc, identity);

beforeEach(async () => {
  clock = new FixedClock(new Date('2026-12-02T10:00:00.000Z'));
  const ids = new SequentialIds();
  inner = new InMemoryTransactionalStore();
  const store = new ChainedAuditStore(inner);
  const kv = new InMemoryKeyValueStore(clock);
  publisher = new RecordingPublisher();
  jira = new FakeJira();
  configSvc = new ConfigurationService({ store, kv, publisher, clock, ids });
  const cfg = createNexaWorkTemplate({ adminAccountId: ADMIN });
  cfg.roleAssignments.push(
    { accountId: IC, roles: ['INCIDENT_COMMANDER'] },
    { accountId: RM, roles: ['RELEASE_MANAGER'] },
    { accountId: EM, roles: ['ENG_MANAGER'] },
    { accountId: DEVOPS, roles: ['DEVOPS'] },
    { accountId: DEV, roles: ['DEVELOPER'] },
    { accountId: QA, roles: ['QA'] },
    { accountId: VIEWER, roles: ['VIEWER'] },
  );
  cfg.services = cfg.services.map((s) => (s.id === 'booking-api' ? { ...s, ownerAccountIds: [DEV] } : s));
  // These tests cover the signal/person-based MONITORING_HEALTHY path, which applies when no recovery policy is
  // configured. The policy-driven path is covered in tests/e2e/recovery-verification.test.ts.
  cfg.recoveryPolicies = [];
  const admin = await actor(ADMIN);
  await configSvc.saveDraft(admin, cfg);
  await configSvc.activate(admin, 0);
  const runner = new CommandRunner({ store, publisher, clock, ids });
  const history = new KvReliabilityHistory(kv);
  learning = new LearningService({ runner, store, query: inner, history, config: configSvc, clock, ids });
  orchestration = new OrchestrationService({
    runner,
    store,
    query: inner,
    jira,
    config: configSvc,
    clock,
    onTaskDone: (t) => learning.onTaskDone(t),
  });
  incidents = new IncidentService({
    runner,
    store,
    query: inner,
    kv,
    config: configSvc,
    clock,
    ids,
    planner: orchestration,
  });
  mitigations = new MitigationService({ runner, store, query: inner, config: configSvc, clock, ids });
  releases = new ReleaseService({
    runner,
    store,
    query: inner,
    config: configSvc,
    jira: new InMemoryJiraLookup(),
    history,
    clock,
    ids,
  });
  audit = new AuditService({ query: inner });
  route = createIngestionRouter(incidents, mitigations, releases);
});

const at = (m = 0) => new Date(clock.now().getTime() + m * 60_000).toISOString();
const ev = (type: IngestionEvent['type'], data: Record<string, unknown>, occurredAt = at()) =>
  ingestionSchema.parse({
    schemaVersion: 1,
    type,
    source: 'SIMULATOR',
    id: `e-${(seq += 1)}`,
    occurredAt,
    data,
  });
async function drain() {
  const handle = createDomainEventHandler({ orchestration, learning });
  for (let i = 0; i < 5 && publisher.published.length > 0; i += 1) {
    for (const e of publisher.published.splice(0)) await handle(e);
  }
}

/** Scenario 2 up to a successful rollback: incident is VERIFYING with a verification round. */
async function mitigatedIncident() {
  await route(
    ev(
      'DeploymentEvent',
      { deploymentId: 'dep-1', service: 'booking-api', phase: 'COMPLETED', version: '2.4.0' },
      at(-12),
    ),
  );
  const { incidentId } = (await route(
    ev('MonitoringAlert', {
      alertId: 'A1',
      service: 'booking-api',
      signal: 'error_rate',
      value: 12,
      threshold: 2,
      status: 'FIRING',
      summary: '5xx',
    }),
  )) as { incidentId: string };
  let v = await incidents.triage(await actor(IC), incidentId, 1, 'P1', IC);
  v = await incidents.startInvestigation(await actor(IC), incidentId, v.incident.version);
  await incidents.decideCause(
    await actor(DEV),
    incidentId,
    v.incident.version,
    'deployment:dep-1',
    'CONFIRMED',
    'Pool size regression in 2.4.0',
  );
  let m = await mitigations.propose(await actor(DEVOPS), {
    incidentId,
    type: 'ROLLBACK',
    description: 'Roll back to 2.3.9',
    riskNote: '',
    evidenceRefs: [],
  });
  m = await mitigations.approve(await actor(RM), m.proposal.id, 1);
  m = await mitigations.approve(await actor(IC), m.proposal.id, m.proposal.version);
  m = await mitigations.startExecution(await actor(DEVOPS), m.proposal.id, m.proposal.version);
  clock.advance(5 * 60_000);
  await mitigations.recordExecution(
    await actor(DEVOPS),
    m.proposal.id,
    m.proposal.version,
    'SUCCESS',
    'Rolled back at 10:17',
  );
  await drain();
  return incidentId;
}

describe('RecoveryGuard (Scenario 2 recovery, Scenario 5 bypass attempts)', () => {
  it('QA blocks restoration until verified; owner and health confirm; only the IC restores', async () => {
    const id = await mitigatedIncident();
    let v = await incidents.get(await actor(IC), id);
    expect(v.incident).toMatchObject({ status: 'VERIFYING', recovery: { round: 1, status: 'NOT_READY' } });
    expect(v.incident.recovery?.checks.find((c) => c.id === 'MITIGATION_EXECUTED')?.status).toBe('PASSED');

    // Health signal arriving AFTER the mitigation satisfies monitoring automatically (signed ingestion).
    clock.advance(2 * 60_000);
    await route(ev('HealthSignal', { service: 'booking-api', healthy: true, summary: 'error rate 0.1%' }));
    // Owner confirmation: only the registered owner may submit it.
    v = await incidents.get(await actor(DEV), id);
    expect(v.submittableChecks).toEqual(['SERVICE_OWNER_CONFIRMED:booking-api']);
    await expect(
      incidents.submitRecoveryCheck(await actor(QA), id, v.incident.version, {
        checkId: 'SERVICE_OWNER_CONFIRMED:booking-api',
        outcome: 'PASSED',
        summary: 'looks fine',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    v = await incidents.submitRecoveryCheck(await actor(DEV), id, v.incident.version, {
      checkId: 'SERVICE_OWNER_CONFIRMED:booking-api',
      outcome: 'PASSED',
      summary: 'Bookings healthy',
    });

    // Scenario 5: restoration is refused while QA is missing, even for the IC.
    expect(v.incident.recovery?.status).toBe('NOT_READY');
    await expect(incidents.confirmRestoration(await actor(IC), id, v.incident.version)).rejects.toMatchObject(
      {
        code: 'PRECONDITION_FAILED',
        reasons: ['Missing: QA_REGRESSION_PASSED'],
      },
    );
    // QA result from the CI pipeline (signed QaResult)
    expect(
      await route(
        ev('QaResult', {
          suiteId: 'regression',
          kind: 'REGRESSION',
          passed: true,
          total: 412,
          failed: 0,
          incidentId: id,
        }),
      ),
    ).toMatchObject({ status: 'accepted' });
    v = await incidents.get(await actor(IC), id);
    expect(v.incident.recovery?.status).toBe('READY');
    expect(v.allowedActions).toContain('confirmRestoration');

    // Scenario 5: a non-IC cannot confirm restoration.
    await expect(
      incidents.confirmRestoration(await actor(DEVOPS), id, v.incident.version),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    v = await incidents.confirmRestoration(await actor(IC), id, v.incident.version);
    expect(v.incident).toMatchObject({
      status: 'RESTORED',
      recovery: { status: 'CONFIRMED', confirmedBy: IC },
    });

    // A P1 cannot be closed before its postmortem is published.
    await expect(incidents.close(await actor(IC), id, v.incident.version)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('a failed QA regression reopens the investigation (V3) and audits it', async () => {
    const id = await mitigatedIncident();
    await route(
      ev('QaResult', {
        suiteId: 'regression',
        kind: 'REGRESSION',
        passed: false,
        total: 412,
        failed: 3,
        incidentId: id,
      }),
    );
    const v = await incidents.get(await actor(IC), id);
    expect(v.incident).toMatchObject({ status: 'INVESTIGATING', recovery: { status: 'FAILED' } });
    expect([...inner.outbox.values()].some((e) => e.type === 'RecoveryVerificationFailed')).toBe(true);
  });

  it('health evidence observed before the mitigation does not satisfy monitoring', async () => {
    const id = await mitigatedIncident();
    await route(ev('HealthSignal', { service: 'booking-api', healthy: true }, at(-30)));
    const v = await incidents.get(await actor(IC), id);
    expect(v.incident.recovery?.checks.find((c) => c.id === 'MONITORING_HEALTHY')?.status).toBe('MISSING');
  });

  it('skip mitigation requires the IC; no-mitigation verification marks MITIGATION_EXECUTED not applicable', async () => {
    const { incidentId } = (await route(
      ev('MonitoringAlert', {
        alertId: 'DB1',
        service: 'database-infrastructure',
        signal: 'infra',
        value: 40,
        threshold: 5,
        status: 'FIRING',
        summary: 'lag',
      }),
    )) as { incidentId: string };
    let v = await incidents.triage(await actor(IC), incidentId, 1, 'P2', IC);
    v = await incidents.startInvestigation(await actor(IC), incidentId, v.incident.version);
    await expect(
      incidents.skipMitigation(await actor(DEVOPS), incidentId, v.incident.version, 'Failover healed itself'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    v = await incidents.skipMitigation(
      await actor(IC),
      incidentId,
      v.incident.version,
      'Failover healed itself',
    );
    expect(v.incident.recovery?.checks[0]).toMatchObject({
      id: 'MITIGATION_EXECUTED',
      status: 'NOT_APPLICABLE',
    });
  });
});

describe('closed loop: postmortem -> next release (PRD §2)', () => {
  async function restoredIncident() {
    const id = await mitigatedIncident();
    clock.advance(2 * 60_000);
    await route(ev('HealthSignal', { service: 'booking-api', healthy: true }));
    let v = await incidents.get(await actor(DEV), id);
    await incidents.submitRecoveryCheck(await actor(DEV), id, v.incident.version, {
      checkId: 'SERVICE_OWNER_CONFIRMED:booking-api',
      outcome: 'PASSED',
      summary: 'ok',
    });
    await route(
      ev('QaResult', {
        suiteId: 'regression',
        kind: 'REGRESSION',
        passed: true,
        total: 10,
        failed: 0,
        incidentId: id,
      }),
    );
    v = await incidents.get(await actor(IC), id);
    await incidents.confirmRestoration(await actor(IC), id, v.incident.version);
    return id;
  }

  it('publishing creates history, prevention Jira tasks and a policy proposal; the next release is blocked until resolved', async () => {
    const id = await restoredIncident();
    // Postmortem
    let pm = await learning.generateDraft(await actor(IC), id);
    expect(pm.postmortem).toMatchObject({
      status: 'DRAFT',
      confirmedRootCause: expect.stringMatching(
        /^Deployment 2\.4\.0 of booking-api completed 12 min before detection/,
      ),
    });
    await expect(learning.publish(await actor(IC), id, 1)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    pm = await learning.update(await actor(IC), id, 1, {
      summary: 'Pool sizing change exhausted connections.',
      tags: ['db-connection'],
      preventionActions: [
        {
          title: 'Load-test pool limits before connection-handling releases',
          serviceId: 'booking-api',
          releaseRequirement: { evidenceKind: 'LOAD_TEST', tagsAny: ['db-connection'] },
        },
      ],
    });
    pm = await learning.publish(await actor(IC), id, pm.postmortem!.version);
    expect(pm.postmortem?.status).toBe('PUBLISHED');
    await drain(); // PostmortemPublished -> history, prevention task (Jira), proposal

    const tasks = (await orchestration.listForIncident(await actor(IC), id)).tasks;
    const prevention = tasks.find((t) => t.origin.kind === 'PREVENTION')!;
    expect(prevention).toMatchObject({ teamId: 'development', status: 'OPEN' });
    expect(prevention.jiraIssueKey).toMatch(/^NEX-/);
    const [proposal] = await learning.listProposals(await actor(ADMIN));
    expect(proposal?.gate.requiresAnyOf).toEqual(['LOAD_TEST']);

    // The incident can now be closed.
    const closed = await incidents.close(
      await actor(IC),
      id,
      (await incidents.get(await actor(IC), id)).incident.version,
    );
    expect(closed.incident.status).toBe('CLOSED');

    // Policy proposal: only a human admin who is a Jira admin may activate it.
    await expect(learning.activateProposal(await actor(IC), proposal!.id, 1)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const activated = await learning.activateProposal(await actor(ADMIN), proposal!.id, 1);
    expect(activated).toMatchObject({ status: 'ACTIVATED', activatedConfigVersion: 2 });
    expect(
      (await configSvc.getActive())?.config.riskConfig.gates.some((g) => g.id === proposal!.gate.id),
    ).toBe(true);

    // ---- The next release (Scenario 1) on the same service and tag ----
    let r = await releases.create(await actor(DEV), {
      name: 'Booking API 2.5 - connection retry',
      description: '',
      serviceIds: ['booking-api'],
      jiraIssueKeys: [],
      tags: ['db-connection'],
      changeProfile: {
        complexity: 'MEDIUM',
        hasDbMigration: false,
        dbMigrationReversible: null,
        requiredQaSuites: ['regression'],
      },
      plannedStart: null,
    });
    r = await releases.addEvidence(await actor(DEV), r.release.id, 1, {
      kind: 'ROLLBACK_PLAN',
      outcome: 'PASSED',
      summary: 'rehearsed',
    });
    r = await releases.submitForAssessment(await actor(DEV), r.release.id, r.release.version);
    expect(r.release.status).toBe('BLOCKED');
    expect(r.release.assessment?.historicalWarnings[0]?.incidentId).toBe(id);
    const blockingGates = r.release.assessment?.gateResults
      .filter((g) => g.status !== 'PASS' && g.status !== 'NOT_APPLICABLE')
      .map((g) => g.gateId);
    expect(blockingGates).toEqual(expect.arrayContaining(['g2-recurrence-prevention', proposal!.gate.id]));

    // Prevention work is completed in Jira -> sync marks it DONE -> history updated -> G2 passes.
    jira.issues.get(prevention.jiraIssueKey!)!.category = 'done';
    await orchestration.syncIncident(await actor(IC), id);
    // The learned gate still needs a passing load test (from the CI pipeline).
    await route(
      ev('QaResult', {
        suiteId: 'pool-load',
        kind: 'LOAD_TEST',
        passed: true,
        total: 1,
        failed: 0,
        releaseId: r.release.id,
      }),
    );
    r = await releases.get(await actor(DEV), r.release.id);
    r = await releases.addEvidence(await actor(QA), r.release.id, r.release.version, {
      kind: 'QA_RESULT',
      outcome: 'PASSED',
      suiteId: 'regression',
      summary: 'green',
    });
    expect(r.release.assessment?.decision).toBe('ELIGIBLE');
    expect(r.release.status).toBe('AWAITING_APPROVAL');

    // Audit: the incident's chain verifies end to end.
    const verified = await audit.verify(await actor(ADMIN), `incident:${id}`);
    expect(verified).toMatchObject({ valid: true, breaks: [] });
    expect(verified.checked).toBeGreaterThan(10);
    await expect(audit.verify(await actor(VIEWER), `incident:${id}`)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('applying publication side effects twice is idempotent', async () => {
    const id = await restoredIncident();
    await learning.generateDraft(await actor(IC), id);
    await learning.update(await actor(IC), id, 1, {
      tags: ['db-connection'],
      confirmedRootCause: 'Pool sizing regression',
      preventionActions: [
        { title: 'Add saturation alert', serviceId: 'booking-api', releaseRequirement: null },
      ],
    });
    await learning.publish(await actor(IC), id, 2);
    const first = await learning.applyPublished(id);
    const second = await learning.applyPublished(id);
    expect(first.tasks).toBe(1);
    expect(second).toMatchObject({ tasks: 0, proposals: 0 });
  });

  it('reopening a restored incident invalidates its recovery', async () => {
    const id = await restoredIncident();
    const v = await incidents.get(await actor(IC), id);
    const r = await incidents.reopen(
      await actor(IC),
      id,
      v.incident.version,
      'Errors returned 10 minutes later',
    );
    expect(r.incident).toMatchObject({ status: 'INVESTIGATING', recovery: null, reopenCount: 1 });
  });
});

describe('policy proposal re-apply (site bug 2026-12-02)', () => {
  it('an activated proposal whose gate was dropped from the configuration is listed and can be re-applied', async () => {
    const id = await (async () => {
      const i = await mitigatedIncident();
      clock.advance(2 * 60_000);
      await route(ev('HealthSignal', { service: 'booking-api', healthy: true }));
      const v = await incidents.get(await actor(DEV), i);
      await incidents.submitRecoveryCheck(await actor(DEV), i, v.incident.version, {
        checkId: 'SERVICE_OWNER_CONFIRMED:booking-api',
        outcome: 'PASSED',
        summary: 'ok',
      });
      await route(
        ev('QaResult', {
          suiteId: 'regression',
          kind: 'REGRESSION',
          passed: true,
          total: 1,
          failed: 0,
          incidentId: i,
        }),
      );
      await incidents.confirmRestoration(
        await actor(IC),
        i,
        (await incidents.get(await actor(IC), i)).incident.version,
      );
      return i;
    })();
    await learning.generateDraft(await actor(IC), id);
    await learning.update(await actor(IC), id, 1, {
      confirmedRootCause: 'Pool sizing regression',
      tags: ['db-connection'],
      preventionActions: [
        {
          title: 'Load-test pool limits',
          serviceId: 'booking-api',
          releaseRequirement: { evidenceKind: 'LOAD_TEST', tagsAny: ['db-connection'] },
        },
      ],
    });
    await learning.publish(await actor(IC), id, 2);
    await drain();
    const admin = await actor(ADMIN);
    const [p] = await learning.listProposals(admin);
    await learning.activateProposal(admin, p!.id, 1);
    // An admin activates an older configuration that lacks the gate (e.g. from a draft saved earlier).
    const v1 = (await inner.getEntity<{ config: unknown }>('configuration', 'v1'))!.payload.config;
    await configSvc.activateDerived(admin, v1, 2, 'config.activate');
    const listed = await learning.listProposals(admin);
    expect(listed).toEqual([expect.objectContaining({ id: p!.id, status: 'ACTIVATED', gateMissing: true })]);
    const re = await learning.activateProposal(admin, p!.id, 3);
    expect(re).toMatchObject({ status: 'ACTIVATED', activatedConfigVersion: 4 });
    expect(await learning.listProposals(admin)).toEqual([]);
    await expect(learning.activateProposal(admin, p!.id, 4)).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });
  });
});
