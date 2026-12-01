import { beforeEach, describe, expect, it } from 'vitest';
import {
  ingestionSchema,
  type IncidentIngestionEvent,
  type IngestionEvent,
} from '../../src/contracts/ingestion';
import {
  FakeJira,
  FixedClock,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { IncidentService } from '../../src/modules/incident/application/incident-service';
import { createIngestionRouter } from '../../src/modules/incident/application/ingestion-router';
import { MitigationService } from '../../src/modules/mitigation/application/mitigation-service';
import { createDomainEventHandler } from '../../src/modules/orchestration/application/event-handlers';
import { OrchestrationService } from '../../src/modules/orchestration/application/orchestration-service';
import { TransientJiraError } from '../../src/modules/orchestration/application/ports';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';
import { redeliverOutbox } from '../../src/platform/events/outbox';

const ADMIN = 'admin-1';
const IC = 'ic-1';
const RM = 'rm-1';
const DEVOPS = 'devops-1';
const DEVOPS2 = 'devops-2';
const QA = 'qa-1';
const VIEWER = 'viewer-1';

let clock: FixedClock;
let store: InMemoryTransactionalStore;
let kv: InMemoryKeyValueStore;
let publisher: RecordingPublisher;
let jira: FakeJira;
let configSvc: ConfigurationService;
let incidents: IncidentService;
let orchestration: OrchestrationService;
let mitigations: MitigationService;
let seq = 0;

const identity = { isJiraAdmin: async (id: string) => id === ADMIN };
const actor = (id: string) => resolveActor(id, configSvc, identity);

beforeEach(async () => {
  clock = new FixedClock(new Date('2026-12-02T10:00:00.000Z'));
  const ids = new SequentialIds();
  store = new InMemoryTransactionalStore();
  kv = new InMemoryKeyValueStore(clock);
  publisher = new RecordingPublisher();
  jira = new FakeJira();
  configSvc = new ConfigurationService({ store, kv, publisher, clock, ids });
  const cfg = createNexaWorkTemplate({ adminAccountId: ADMIN });
  cfg.roleAssignments.push(
    { accountId: IC, roles: ['INCIDENT_COMMANDER'] },
    { accountId: RM, roles: ['RELEASE_MANAGER'] },
    { accountId: DEVOPS, roles: ['DEVOPS'] },
    { accountId: DEVOPS2, roles: ['DEVOPS'] },
    { accountId: QA, roles: ['QA'] },
    { accountId: VIEWER, roles: ['VIEWER'] },
  );
  const admin = await actor(ADMIN);
  expect((await configSvc.saveDraft(admin, cfg)).errors).toEqual([]);
  await configSvc.activate(admin, 0);
  const runner = new CommandRunner({ store, publisher, clock, ids });
  orchestration = new OrchestrationService({ runner, store, query: store, jira, config: configSvc, clock });
  incidents = new IncidentService({
    runner,
    store,
    query: store,
    kv,
    config: configSvc,
    clock,
    ids,
    planner: orchestration,
  });
  mitigations = new MitigationService({ runner, store, query: store, config: configSvc, clock, ids });
});

const at = (m = 0) => new Date(clock.now().getTime() + m * 60_000).toISOString();
const envelope = (type: IngestionEvent['type'], data: Record<string, unknown>, occurredAt = at()) =>
  ingestionSchema.parse({
    schemaVersion: 1,
    type,
    source: 'SIMULATOR',
    id: `e-${(seq += 1)}`,
    occurredAt,
    data,
  });

/** Scenario 2 setup: deployment 12 min before an error-rate alert, triaged and investigating. */
async function investigatingIncident() {
  await incidents.ingest(
    envelope(
      'DeploymentEvent',
      { deploymentId: 'dep-1', service: 'booking-api', phase: 'COMPLETED', version: '2.4.0' },
      at(-12),
    ) as IncidentIngestionEvent,
  );
  const { incidentId } = await incidents.ingest(
    envelope('MonitoringAlert', {
      alertId: 'A1',
      service: 'booking-api',
      signal: 'error_rate',
      value: 12,
      threshold: 2,
      status: 'FIRING',
      summary: '5xx',
    }) as IncidentIngestionEvent,
  );
  let v = await incidents.triage(await actor(IC), incidentId!, 1, 'P1', IC);
  v = await incidents.startInvestigation(await actor(IC), incidentId!, v.incident.version);
  return v.incident;
}

/** Runs the queue consumer over everything published so far (exactly as the Forge consumer would). */
async function drainQueue() {
  const handle = createDomainEventHandler({ orchestration });
  const events = publisher.published.splice(0);
  for (const e of events) await handle(e);
}

describe('Team Orchestrator: real Jira tasks per team (Scenario 2)', () => {
  it('triage plans role-specific tasks; the consumer creates one Jira issue each, linked by dependency', async () => {
    const inc = await investigatingIncident();
    const { tasks } = await orchestration.listForIncident(await actor(IC), inc.id);
    expect(tasks.map((t) => t.teamId).sort()).toEqual(['crm', 'development', 'devops', 'operations', 'qa']);
    expect(tasks.every((t) => t.status === 'PENDING_CREATE')).toBe(true);

    await drainQueue();
    const after = await orchestration.listForIncident(await actor(IC), inc.id);
    expect(after.tasks.every((t) => t.status === 'OPEN' && t.jiraIssueKey?.startsWith('NEX-'))).toBe(true);
    expect(jira.createCalls).toBe(5);
    const qa = after.tasks.find((t) => t.teamId === 'qa')!;
    const dev = after.tasks.find((t) => t.teamId === 'development')!;
    expect(jira.links).toContainEqual({
      outward: dev.jiraIssueKey,
      inward: qa.jiraIssueKey,
      type: 'Relates',
    });
    expect(after.blockers).toEqual([
      {
        taskId: qa.id,
        teamId: 'qa',
        blockedBy: [
          { taskId: dev.id, teamId: 'development', jiraIssueKey: dev.jiraIssueKey, crossTeam: true },
        ],
      },
    ]);
    expect(jira.issues.get(qa.jiraIssueKey!)?.labels).toEqual(['incidentbridge', qa.idempotencyLabel]);
  });

  it('Scenario 6: duplicate event delivery never duplicates Jira issues', async () => {
    const inc = await investigatingIncident();
    const events = [...publisher.published];
    await drainQueue();
    const handle = createDomainEventHandler({ orchestration });
    for (const e of events) await handle(e); // the queue delivers everything again
    expect(jira.createCalls).toBe(5);
    expect((await orchestration.listForIncident(await actor(IC), inc.id)).tasks).toHaveLength(5);
  });

  it('crash after Jira create but before save: the retry adopts the existing issue by label', async () => {
    const inc = await investigatingIncident();
    const { tasks } = await orchestration.listForIncident(await actor(IC), inc.id);
    const t = tasks[0]!;
    // Simulate: issue exists in Jira, but our task is still PENDING_CREATE
    await jira.createIssue({
      projectKey: 'NEX',
      summary: t.title,
      labels: ['incidentbridge', t.idempotencyLabel],
      assigneeAccountId: null,
    });
    const r = await orchestration.createJiraIssues([t.id]);
    expect(r.adopted).toEqual([t.id]);
    expect(jira.createCalls).toBe(1);
  });

  it('transient Jira failures are retried; the task stays PENDING_CREATE with the error visible', async () => {
    const inc = await investigatingIncident();
    jira.failNextCreate = 'transient';
    await expect(drainQueue()).rejects.toBeInstanceOf(TransientJiraError);
    const pending = (await orchestration.listForIncident(await actor(IC), inc.id)).tasks.filter(
      (t) => t.status === 'PENDING_CREATE',
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]?.lastError).toMatch(/503/);
    await orchestration.reconcile();
    expect(
      (await orchestration.listForIncident(await actor(IC), inc.id)).tasks.every((t) => t.status === 'OPEN'),
    ).toBe(true);
  });

  it('without a Jira mapping, tasks are kept and explain why (no retry storm)', async () => {
    const admin = await actor(ADMIN);
    const cfg = (await configSvc.getActive())!.config;
    await configSvc.saveDraft(admin, { ...cfg, jira: null });
    await configSvc.activate(admin, 1);
    const inc = await investigatingIncident();
    await drainQueue();
    const { tasks } = await orchestration.listForIncident(await actor(IC), inc.id);
    expect(
      tasks.every(
        (t) => t.status === 'PENDING_CREATE' && t.lastError === 'No Jira project mapping is configured.',
      ),
    ).toBe(true);
  });

  it('Jira status sync: acknowledgement, done, deleted issue becomes ORPHANED; blockers clear', async () => {
    const inc = await investigatingIncident();
    await drainQueue();
    const { tasks } = await orchestration.listForIncident(await actor(IC), inc.id);
    const dev = tasks.find((t) => t.teamId === 'development')!;
    const crm = tasks.find((t) => t.teamId === 'crm')!;
    jira.issues.get(dev.jiraIssueKey!)!.category = 'done';
    jira.issues.delete(crm.jiraIssueKey!);
    clock.advance(60_000);
    const synced = await orchestration.syncIncident(await actor(DEVOPS), inc.id);
    expect(synced.tasks.find((t) => t.id === dev.id)).toMatchObject({
      status: 'DONE',
      acknowledgedAt: clock.now().toISOString(),
    });
    expect(synced.tasks.find((t) => t.id === crm.id)?.status).toBe('ORPHANED');
    expect(synced.blockers).toEqual([]);
    expect([...store.outbox.values()].some((e) => e.type === 'ResponseTaskAcknowledged')).toBe(true);
    await expect(orchestration.syncIncident(await actor(VIEWER), inc.id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('Mitigation: governed rollback (Scenario 2, Scenario 5)', () => {
  it('propose -> RM + IC approve -> incident MITIGATING + Jira execution task -> execute -> VERIFYING', async () => {
    const inc = await investigatingIncident();
    const alertEvidence = inc.evidence[0]!.id;
    let m = await mitigations.propose(await actor(DEVOPS), {
      incidentId: inc.id,
      type: 'ROLLBACK',
      description: 'Roll back Booking API 2.4.0 to 2.3.9',
      riskNote: 'Reverts connection pool change',
      evidenceRefs: [alertEvidence],
    });
    expect(m.proposal).toMatchObject({
      status: 'AWAITING_APPROVAL',
      requiredRoles: ['RELEASE_MANAGER', 'INCIDENT_COMMANDER'],
    });
    expect(m.proposal.risk.warnings[0]).toMatch(/unknown/); // the deployment has no registered release

    // Scenario 5: unauthorized approvals are refused and audited
    await expect(mitigations.approve(await actor(DEVOPS), m.proposal.id, 1)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(mitigations.approve(await actor(QA), m.proposal.id, 1)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(
      store.audit.filter((a) => a.action === 'mitigation.approve' && a.outcome === 'DENIED'),
    ).toHaveLength(2);

    m = await mitigations.approve(await actor(RM), m.proposal.id, 1);
    expect(m.proposal.status).toBe('AWAITING_APPROVAL');
    m = await mitigations.approve(await actor(IC), m.proposal.id, m.proposal.version);
    expect(m.proposal.status).toBe('APPROVED');
    const afterApproval = await incidents.get(await actor(IC), inc.id);
    expect(afterApproval.incident.status).toBe('MITIGATING');

    await drainQueue();
    const execTask = (await orchestration.listForIncident(await actor(IC), inc.id)).tasks.find(
      (t) => t.origin.kind === 'MITIGATION',
    )!;
    expect(execTask).toMatchObject({ teamId: 'devops', status: 'OPEN' });
    expect(execTask.title).toMatch(/Execute approved ROLLBACK/);

    m = await mitigations.startExecution(await actor(DEVOPS2), m.proposal.id, m.proposal.version);
    m = await mitigations.recordExecution(
      await actor(DEVOPS2),
      m.proposal.id,
      m.proposal.version,
      'SUCCESS',
      'Rolled back at 10:14, error rate falling',
    );
    expect(m.proposal.status).toBe('VERIFIED');
    const verifying = await incidents.get(await actor(IC), inc.id);
    expect(verifying.incident.status).toBe('VERIFYING');
    expect(verifying.incident.evidence.at(-1)).toMatchObject({
      kind: 'MITIGATION_RESULT',
      ref: m.proposal.id,
    });
  });

  it('failed execution sends the incident back to INVESTIGATING', async () => {
    const inc = await investigatingIncident();
    let m = await mitigations.propose(await actor(DEVOPS), {
      incidentId: inc.id,
      type: 'FEATURE_DISABLE',
      description: 'Disable new pooling flag',
      riskNote: '',
      evidenceRefs: [],
    });
    m = await mitigations.approve(await actor(RM), m.proposal.id, 1);
    m = await mitigations.approve(await actor(IC), m.proposal.id, m.proposal.version);
    m = await mitigations.startExecution(await actor(DEVOPS2), m.proposal.id, m.proposal.version);
    m = await mitigations.recordExecution(
      await actor(DEVOPS2),
      m.proposal.id,
      m.proposal.version,
      'FAILURE',
      'Flag service unavailable',
    );
    expect(m.proposal.status).toBe('FAILED');
    expect((await incidents.get(await actor(IC), inc.id)).incident.status).toBe('INVESTIGATING');
  });

  it('new incident evidence invalidates collected approvals (M2)', async () => {
    const inc = await investigatingIncident();
    let m = await mitigations.propose(await actor(DEVOPS), {
      incidentId: inc.id,
      type: 'ROLLBACK',
      description: 'Roll back to 2.3.9',
      riskNote: '',
      evidenceRefs: [],
    });
    m = await mitigations.approve(await actor(RM), m.proposal.id, 1);
    const cur = await incidents.get(await actor(IC), inc.id);
    await incidents.addEvidence(await actor(IC), inc.id, cur.incident.version, {
      kind: 'LOG_EXCERPT',
      summary: 'Errors started before deploy',
      serviceId: null,
    });
    const [listed] = await mitigations.listForIncident(await actor(IC), inc.id);
    expect(listed?.proposal).toMatchObject({ status: 'AWAITING_APPROVAL', approvals: [], invalidations: 1 });
    // The IC's approval now counts against the refreshed state; RM must approve again
    m = await mitigations.approve(await actor(IC), m.proposal.id, m.proposal.version);
    expect(m.proposal.status).toBe('AWAITING_APPROVAL');
    expect(m.proposal.approvals.map((a) => a.role)).toEqual(['INCIDENT_COMMANDER']);
  });

  it('approvals expire; the reconcile job persists EXPIRED; approving afterwards is refused', async () => {
    const inc = await investigatingIncident();
    const m = await mitigations.propose(await actor(DEVOPS), {
      incidentId: inc.id,
      type: 'OPERATIONAL',
      description: 'Scale pool to 200',
      riskNote: '',
      evidenceRefs: [],
    });
    clock.advance(61 * 60_000);
    expect(await mitigations.expireStale()).toBe(1);
    const [listed] = await mitigations.listForIncident(await actor(IC), inc.id);
    expect(listed?.proposal.status).toBe('EXPIRED');
    await expect(mitigations.approve(await actor(RM), m.proposal.id, 2)).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });
  });

  it('cannot propose before investigation; unknown evidence references are refused', async () => {
    const { incidentId } = await incidents.ingest(
      envelope('MonitoringAlert', {
        alertId: 'B1',
        service: 'auth-service',
        signal: 'latency',
        value: 900,
        threshold: 300,
        status: 'FIRING',
        summary: 'slow',
      }) as IncidentIngestionEvent,
    );
    await expect(
      mitigations.propose(await actor(DEVOPS), {
        incidentId: incidentId!,
        type: 'OPERATIONAL',
        description: 'Restart pods',
        riskNote: '',
        evidenceRefs: [],
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    const inc = await investigatingIncident();
    await expect(
      mitigations.propose(await actor(DEVOPS), {
        incidentId: inc.id,
        type: 'OPERATIONAL',
        description: 'Restart pods',
        riskNote: '',
        evidenceRefs: ['nope'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('a signed MitigationResult from automation records the execution only while EXECUTING', async () => {
    const inc = await investigatingIncident();
    let m = await mitigations.propose(await actor(DEVOPS), {
      incidentId: inc.id,
      type: 'ROLLBACK',
      description: 'Roll back',
      riskNote: '',
      evidenceRefs: [],
    });
    const route = createIngestionRouter(incidents, mitigations);
    const result = (outcome: string) =>
      envelope('MitigationResult', {
        mitigationId: m.proposal.id,
        outcome,
        summary: 'Pipeline rollback job #88 finished',
      });
    expect(await route(result('SUCCESS'))).toMatchObject({ status: 'ignored' });
    m = await mitigations.approve(await actor(RM), m.proposal.id, 1);
    m = await mitigations.approve(await actor(IC), m.proposal.id, m.proposal.version);
    m = await mitigations.startExecution(await actor(DEVOPS2), m.proposal.id, m.proposal.version);
    expect(await route(result('SUCCESS'))).toMatchObject({ status: 'accepted', type: 'MitigationResult' });
    expect((await incidents.get(await actor(IC), inc.id)).incident.status).toBe('VERIFYING');
    expect(
      store.audit.some((a) => a.action === 'mitigation.recordExecution' && a.actor.type === 'simulator'),
    ).toBe(true);
  });
});

describe('outbox redelivery (ADR-0005)', () => {
  it('re-pushes events still in the outbox after the grace period', async () => {
    await investigatingIncident();
    for (const e of store.outbox.values()) await kv.set(`outbox:${e.eventId}`, { envelope: e });
    publisher.published.length = 0;
    expect(await redeliverOutbox({ kv, publisher, clock })).toBe(0);
    clock.advance(6 * 60_000);
    const n = await redeliverOutbox({ kv, publisher, clock });
    expect(n).toBeGreaterThan(0);
    expect(publisher.published).toHaveLength(n);
  });
});
