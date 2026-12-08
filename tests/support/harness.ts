/**
 * Shared end-to-end harness: every real application service wired on the in-memory adapters, exactly as
 * src/integrations/forge/composition.ts wires them on Forge. Only the platform edges are fakes (storage, queue,
 * Jira, clock), so these tests exercise the real domain, workflow, policy, authorization and audit code.
 */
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
import { SimulatedMonitoringProvider } from '../../src/integrations/simulated/monitoring-provider';
import { ContextService } from '../../src/modules/context/application/context-service';
import { INCIDENT_ENTITY, IncidentService } from '../../src/modules/incident/application/incident-service';
import type { Incident } from '../../src/modules/incident/domain/types';
import { createIngestionRouter } from '../../src/modules/incident/application/ingestion-router';
import { LearningService } from '../../src/modules/learning/application/learning-service';
import { MitigationService } from '../../src/modules/mitigation/application/mitigation-service';
import { createDomainEventHandler } from '../../src/modules/orchestration/application/event-handlers';
import { OrchestrationService } from '../../src/modules/orchestration/application/orchestration-service';
import { RecoveryMonitoringService } from '../../src/modules/recovery/application/recovery-monitoring-service';
import type { TelemetryProfile } from '../../src/modules/recovery/domain/monitoring';
import { ReportingService } from '../../src/modules/reporting/application/reporting-service';
import { ReleaseService } from '../../src/modules/release/application/release-service';
import { KvReliabilityHistory } from '../../src/modules/risk/application/history-store';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { AuditService } from '../../src/platform/audit/audit-service';
import { ChainedAuditStore } from '../../src/platform/audit/chain';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import type { OrganizationConfiguration } from '../../src/platform/configuration/schema';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';
import { DemoService, TELEMETRY_PROFILE_KEY } from '../../src/platform/demo/demo-service';

export const USERS = {
  ADMIN: 'admin-1',
  IC: 'ic-1',
  RM: 'rm-1',
  EM: 'em-1',
  DEVOPS: 'devops-1',
  DEV: 'dev-1', // registered owner of booking-api
  QA: 'qa-1',
  VIEWER: 'viewer-1',
  STRANGER: 'stranger-1', // signed in to Jira, no IncidentBridge role
} as const;

export async function createHarness(o: { tweak?: (c: OrganizationConfiguration) => void } = {}) {
  const clock = new FixedClock(new Date('2026-12-07T10:00:00.000Z'));
  const ids = new SequentialIds();
  const inner = new InMemoryTransactionalStore();
  const store = new ChainedAuditStore(inner);
  const kv = new InMemoryKeyValueStore(clock);
  const publisher = new RecordingPublisher();
  const jira = new FakeJira();
  const config = new ConfigurationService({ store, kv, publisher, clock, ids });
  const identity = { isJiraAdmin: async (id: string) => id === USERS.ADMIN };
  const actor = (id: string) => resolveActor(id, config, identity);

  const cfg = createNexaWorkTemplate({ adminAccountId: USERS.ADMIN });
  cfg.roleAssignments.push(
    { accountId: USERS.IC, roles: ['INCIDENT_COMMANDER'] },
    { accountId: USERS.RM, roles: ['RELEASE_MANAGER'] },
    { accountId: USERS.EM, roles: ['ENG_MANAGER'] },
    { accountId: USERS.DEVOPS, roles: ['DEVOPS'] },
    { accountId: USERS.DEV, roles: ['DEVELOPER'] },
    { accountId: USERS.QA, roles: ['QA'] },
    { accountId: USERS.VIEWER, roles: ['VIEWER'] },
  );
  cfg.services = cfg.services.map((s) =>
    s.id === 'booking-api' ? { ...s, ownerAccountIds: [USERS.DEV] } : s,
  );
  o.tweak?.(cfg);
  const admin = await actor(USERS.ADMIN);
  await config.saveDraft(admin, cfg);
  await config.activate(admin, 0);

  const runner = new CommandRunner({ store, publisher, clock, ids });
  const history = new KvReliabilityHistory(kv);
  const learning = new LearningService({ runner, store, query: inner, history, config, clock, ids });
  const orchestration = new OrchestrationService({
    runner,
    store,
    query: inner,
    jira,
    config,
    clock,
    onTaskDone: (t) => learning.onTaskDone(t),
  });
  const incidents = new IncidentService({
    runner,
    store,
    query: inner,
    kv,
    config,
    clock,
    ids,
    planner: orchestration,
  });
  const mitigations = new MitigationService({ runner, store, query: inner, config, clock, ids });
  const releases = new ReleaseService({
    runner,
    store,
    query: inner,
    config,
    jira: new InMemoryJiraLookup(),
    history,
    clock,
    ids,
  });
  const simulated = new SimulatedMonitoringProvider(async (serviceId) => {
    const p = await kv.get<{ profile: TelemetryProfile }>(TELEMETRY_PROFILE_KEY(serviceId));
    return p?.profile ?? 'RECOVERING';
  });
  const recovery = new RecoveryMonitoringService({
    runner,
    store,
    query: inner,
    config,
    clock,
    ids,
    provider: (active) => (active.config.organization.demoMode ? simulated : null),
  });
  const route = createIngestionRouter(incidents, mitigations, releases, recovery);
  const audit = new AuditService({ query: inner });
  const demo = new DemoService({
    runner,
    kv,
    config,
    ingest: route,
    clock,
    ids,
    incidents: {
      status: async (id) => (await store.getEntity<Incident>(INCIDENT_ENTITY, id))?.payload.status,
      archive: (a, id) => incidents.archiveSimulated(a, id),
    },
  });
  const context = new ContextService({
    incidents,
    orchestration,
    mitigations,
    learning,
    store,
    query: inner,
    config,
    clock,
  });

  const reporting = new ReportingService({ query: inner, config, clock });

  let seq = 0;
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
  /** Delivers queued domain events to the consumers (Jira task planning, learning), like the Forge queue. */
  async function drain() {
    const handle = createDomainEventHandler({ orchestration, learning });
    for (let i = 0; i < 5 && publisher.published.length > 0; i += 1) {
      for (const e of publisher.published.splice(0)) await handle(e);
    }
  }
  const auditFor = (incidentId: string) =>
    [...inner.audit.values()].filter((a) => a.correlationId === `incident:${incidentId}`);
  const eventsOf = (type: string) => [...inner.outbox.values()].filter((e) => e.type === type);

  /** Deployment regression up to a successful, separately approved rollback: incident is VERIFYING. */
  async function mitigatedIncident(service = 'booking-api') {
    const U = USERS;
    await route(
      ev(
        'DeploymentEvent',
        { deploymentId: 'dep-1', service, phase: 'COMPLETED', version: '2.4.0' },
        at(-12),
      ),
    );
    const { incidentId } = (await route(
      ev('MonitoringAlert', {
        alertId: 'A1',
        service,
        signal: 'error_rate',
        value: 12,
        threshold: 2,
        status: 'FIRING',
        summary: '5xx',
      }),
    )) as { incidentId: string };
    const v = await incidents.triage(await actor(U.IC), incidentId, 1, 'P1', U.IC);
    await incidents.startInvestigation(await actor(U.IC), incidentId, v.incident.version);
    let m = await mitigations.propose(await actor(U.DEVOPS), {
      incidentId,
      type: 'ROLLBACK',
      description: 'Roll back to 2.3.9',
      riskNote: '',
      evidenceRefs: [],
    });
    m = await mitigations.approve(await actor(U.RM), m.proposal.id, 1);
    m = await mitigations.approve(await actor(U.IC), m.proposal.id, m.proposal.version);
    m = await mitigations.startExecution(await actor(U.DEVOPS), m.proposal.id, m.proposal.version);
    clock.advance(5 * 60_000);
    await mitigations.recordExecution(
      await actor(U.DEVOPS),
      m.proposal.id,
      m.proposal.version,
      'SUCCESS',
      'Rolled back',
    );
    await drain();
    return incidentId;
  }

  return {
    clock,
    ids,
    inner,
    store,
    kv,
    publisher,
    jira,
    config,
    actor,
    runner,
    learning,
    orchestration,
    incidents,
    mitigations,
    releases,
    recovery,
    route,
    audit,
    demo,
    context,
    reporting,
    history,
    ev,
    at,
    drain,
    auditFor,
    eventsOf,
    mitigatedIncident,
    identity,
    /** Services exactly as the Rovo action handlers receive them (src/triggers/rovo-actions.ts). */
    agentServices: { incidents, orchestration, mitigations, learning, releases, config, identity, context },
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;
