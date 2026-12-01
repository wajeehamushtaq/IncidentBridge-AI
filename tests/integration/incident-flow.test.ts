import { beforeEach, describe, expect, it } from 'vitest';
import {
  ingestionSchema,
  type IncidentIngestionEvent,
  type IngestionEvent,
} from '../../src/contracts/ingestion';
import {
  FixedClock,
  InMemoryHistory,
  InMemoryJiraLookup,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { IncidentService } from '../../src/modules/incident/application/incident-service';
import { ReleaseService } from '../../src/modules/release/application/release-service';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';

const ADMIN = 'admin-1';
const IC = 'ic-1';
const DEV = 'dev-1'; // owner of booking-api
const QA = 'qa-1';
const RM = 'rm-1';
const OPS = 'ops-1';
const VIEWER = 'viewer-1';

let clock: FixedClock;
let store: InMemoryTransactionalStore;
let kv: InMemoryKeyValueStore;
let configSvc: ConfigurationService;
let incidents: IncidentService;
let releases: ReleaseService;
let seq = 0;

const identity = { isJiraAdmin: async (id: string) => id === ADMIN };
const actor = (id: string) => resolveActor(id, configSvc, identity);

beforeEach(async () => {
  clock = new FixedClock(new Date('2026-12-02T10:00:00.000Z'));
  const ids = new SequentialIds();
  store = new InMemoryTransactionalStore();
  kv = new InMemoryKeyValueStore(clock);
  const publisher = new RecordingPublisher();
  configSvc = new ConfigurationService({ store, kv, publisher, clock, ids });
  const cfg = createNexaWorkTemplate({ adminAccountId: ADMIN });
  cfg.roleAssignments.push(
    { accountId: IC, roles: ['INCIDENT_COMMANDER'] },
    { accountId: DEV, roles: ['DEVELOPER'] },
    { accountId: QA, roles: ['QA'] },
    { accountId: RM, roles: ['RELEASE_MANAGER'] },
    { accountId: OPS, roles: ['OPS'] },
    { accountId: VIEWER, roles: ['VIEWER'] },
  );
  cfg.services = cfg.services.map((s) => (s.id === 'booking-api' ? { ...s, ownerAccountIds: [DEV] } : s));
  const admin = await actor(ADMIN);
  expect((await configSvc.saveDraft(admin, cfg)).errors).toEqual([]);
  await configSvc.activate(admin, 0);
  const runner = new CommandRunner({ store, publisher, clock, ids });
  incidents = new IncidentService({ runner, store, query: store, kv, config: configSvc, clock, ids });
  releases = new ReleaseService({
    runner,
    store,
    query: store,
    config: configSvc,
    jira: new InMemoryJiraLookup(),
    history: new InMemoryHistory(),
    clock,
    ids,
  });
});

const at = (minutesFromNow = 0) => new Date(clock.now().getTime() + minutesFromNow * 60_000).toISOString();
const envelope = (
  type: IngestionEvent['type'],
  data: Record<string, unknown>,
  id?: string,
  occurredAt = at(),
): IncidentIngestionEvent =>
  ingestionSchema.parse({
    schemaVersion: 1,
    type,
    source: 'SIMULATOR',
    id: id ?? `evt-${(seq += 1)}`,
    occurredAt,
    data,
  }) as IncidentIngestionEvent;
const alert = (over: Record<string, unknown> = {}, id?: string) =>
  envelope(
    'MonitoringAlert',
    {
      alertId: 'ALERT-500',
      fingerprint: 'booking-api-5xx',
      service: 'booking-api',
      signal: 'error_rate',
      value: 12.5,
      threshold: 2,
      status: 'FIRING',
      summary: 'HTTP 5xx rate 12.5%',
      ...over,
    },
    id,
  );
const deployment = (phase: string, minutesAgo: number, over: Record<string, unknown> = {}) =>
  envelope(
    'DeploymentEvent',
    { deploymentId: 'dep-24', service: 'booking-api', phase, version: '2.4.0', ...over },
    `dep-24-${phase}-${(seq += 1)}`,
    at(-minutesAgo),
  );

describe('Scenario 2: deployment-related production incident', () => {
  it('deploy 12 min before an error-rate alert => P1, DEPLOYMENT_CORRELATED, HIGH hypothesis (not confirmed)', async () => {
    await incidents.ingest(deployment('STARTED', 15));
    await incidents.ingest(deployment('COMPLETED', 12));
    const r = await incidents.ingest(alert());
    expect(r).toMatchObject({ status: 'accepted', merged: false });
    const view = await incidents.get(await actor(IC), r.incidentId!);
    expect(view.incident).toMatchObject({
      severity: 'P1',
      status: 'DETECTED',
      classification: 'DEPLOYMENT_CORRELATED',
      source: 'ALERT',
    });
    expect(view.incident.suspectedCauses[0]).toMatchObject({
      id: 'deployment:dep-24',
      confidence: 'HIGH',
      status: 'HYPOTHESIS',
    });
    expect(view.incident.affectedServiceIds).toEqual(
      expect.arrayContaining(['booking-api', 'customer-portal', 'notification-service']),
    );
    expect(view.relatedDeployments[0]).toMatchObject({ deploymentId: 'dep-24', unapproved: true });
    expect(view.rankedEvidence[0]?.kind).toBe('ALERT');
  });

  it('out-of-order: the deployment arrives after the alert and the incident is re-correlated', async () => {
    const r = await incidents.ingest(alert());
    expect((await incidents.get(await actor(IC), r.incidentId!)).incident.classification).toBe(
      'INSUFFICIENT_EVIDENCE',
    );
    await incidents.ingest(deployment('COMPLETED', 12));
    const after = await incidents.get(await actor(IC), r.incidentId!);
    expect(after.incident.classification).toBe('DEPLOYMENT_CORRELATED');
    expect(store.audit.some((a) => a.action === 'incident.recorrelate' && a.actor.type === 'system')).toBe(
      true,
    );
  });

  it('triage -> investigate -> human confirms the cause (IC); a non-owner developer cannot decide', async () => {
    await incidents.ingest(deployment('COMPLETED', 12));
    const { incidentId } = await incidents.ingest(alert());
    let v = await incidents.triage(await actor(IC), incidentId!, 1, 'P1', IC);
    v = await incidents.startInvestigation(await actor(IC), incidentId!, v.incident.version);
    expect(v.incident.status).toBe('INVESTIGATING');

    await expect(
      incidents.decideCause(
        await actor(QA),
        incidentId!,
        v.incident.version,
        'deployment:dep-24',
        'CONFIRMED',
        'looks like it',
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(store.audit.at(-1)).toMatchObject({ outcome: 'DENIED', action: 'incident.confirmCause' });

    v = await incidents.decideCause(
      await actor(DEV),
      incidentId!,
      v.incident.version,
      'deployment:dep-24',
      'CONFIRMED',
      'Pool size regression in 2.4.0',
    );
    expect(v.incident.suspectedCauses[0]).toMatchObject({ status: 'CONFIRMED', decidedBy: DEV });
  });

  it('deployment events move an APPROVED release DEPLOYING -> MONITORING and are not flagged', async () => {
    const dev = await actor(DEV);
    let rv = await releases.create(dev, {
      name: 'Booking 2.4',
      description: '',
      serviceIds: ['booking-api'],
      jiraIssueKeys: [],
      tags: [],
      changeProfile: {
        complexity: 'LOW',
        hasDbMigration: false,
        dbMigrationReversible: null,
        requiredQaSuites: ['regression'],
      },
      plannedStart: null,
    });
    rv = await releases.addEvidence(dev, rv.release.id, 1, {
      kind: 'ROLLBACK_PLAN',
      outcome: 'PASSED',
      summary: 'ok',
    });
    rv = await releases.addEvidence(await actor(QA), rv.release.id, rv.release.version, {
      kind: 'QA_RESULT',
      outcome: 'PASSED',
      suiteId: 'regression',
      summary: 'ok',
    });
    rv = await releases.submitForAssessment(dev, rv.release.id, rv.release.version);
    rv = await releases.approve(await actor(RM), rv.release.id, rv.release.version);
    expect(rv.release.status).toBe('APPROVED');

    await incidents.ingest(deployment('STARTED', 5, { releaseId: rv.release.id }));
    expect((await releases.get(dev, rv.release.id)).release.status).toBe('DEPLOYING');
    await incidents.ingest(deployment('COMPLETED', 2, { releaseId: rv.release.id }));
    expect((await releases.get(dev, rv.release.id)).release.status).toBe('MONITORING');
    const deps = await incidents.deploymentsForRelease(rv.release.id);
    expect(deps[0]).toMatchObject({ phase: 'COMPLETED', unapproved: false });
  });
});

describe('Scenario 3: infrastructure incident without a recent deployment', () => {
  it('classifies INFRASTRUCTURE and never blames a release', async () => {
    await incidents.ingest(deployment('COMPLETED', 300)); // outside the 2h window
    const r = await incidents.ingest(
      alert({
        alertId: 'DB-1',
        fingerprint: 'db-conn',
        service: 'database-infrastructure',
        signal: 'infra',
        summary: 'Replica lag 40s',
      }),
    );
    await incidents.ingest(
      envelope('EvidenceEvent', {
        service: 'database-infrastructure',
        kind: 'INFRA_EVENT',
        summary: 'Primary failover started',
      }),
    );
    const v = await incidents.get(await actor(IC), r.incidentId!);
    expect(v.incident.classification).toBe('INFRASTRUCTURE');
    expect(v.incident.suspectedCauses.every((c) => c.type !== 'DEPLOYMENT')).toBe(true);
    expect(v.incident.severity).toBe('P2');
  });
});

describe('Scenario 4: insufficient / contradictory evidence', () => {
  it('a manual incident with no evidence is INSUFFICIENT_EVIDENCE; contradicting evidence keeps it uncertain', async () => {
    const ops = await actor(OPS);
    let v = await incidents.declare(ops, {
      title: 'Portal slow for some users',
      description: '',
      serviceIds: ['customer-portal'],
      severity: 'P3',
    });
    expect(v.incident).toMatchObject({
      classification: 'INSUFFICIENT_EVIDENCE',
      source: 'MANUAL',
      version: 1,
    });
    v = await incidents.addEvidence(ops, v.incident.id, 1, {
      kind: 'INFRA_EVENT',
      summary: 'CDN cache node restarted',
      serviceId: 'customer-portal',
    });
    expect(v.incident.classification).toBe('INFRASTRUCTURE');
    v = await incidents.addEvidence(ops, v.incident.id, v.incident.version, {
      kind: 'MANUAL_NOTE',
      summary: 'Issue persists on nodes that did not restart',
      serviceId: null,
      stance: { hypothesis: 'INFRASTRUCTURE', direction: 'CONTRADICTS' },
    });
    v = await incidents.addEvidence(ops, v.incident.id, v.incident.version, {
      kind: 'MANUAL_NOTE',
      summary: 'Also seen on direct origin requests',
      serviceId: null,
      stance: { hypothesis: 'INFRASTRUCTURE', direction: 'CONTRADICTS' },
    });
    expect(v.incident.classification).toBe('INSUFFICIENT_EVIDENCE');
    expect(v.incident.suspectedCauses[0]?.contradictingEvidence).toHaveLength(2);
    expect(v.incident.classificationReasons.join(' ')).toMatch(/further investigation/);
  });
});

describe('Scenario 6: duplicate events', () => {
  it('the same alert delivered three times (same id) creates one incident; extra deliveries are duplicates', async () => {
    const e = alert({}, 'delivery-1');
    const results = [await incidents.ingest(e), await incidents.ingest(e), await incidents.ingest(e)];
    expect(results.map((r) => r.status)).toEqual(['accepted', 'duplicate', 'duplicate']);
    const list = await incidents.list(await actor(IC), { openOnly: true, limit: 50 });
    expect(list.items).toHaveLength(1);
  });

  it('re-firings of the same alert (new ids, same fingerprint) merge into the open incident', async () => {
    const first = await incidents.ingest(alert());
    const second = await incidents.ingest(alert({ alertId: 'ALERT-501' }));
    const third = await incidents.ingest(alert({ alertId: 'ALERT-502' }));
    expect([second.incidentId, third.incidentId]).toEqual([first.incidentId, first.incidentId]);
    expect([second.merged, third.merged]).toEqual([true, true]);
    const v = await incidents.get(await actor(IC), first.incidentId!);
    expect(v.incident.alertCount).toBe(3);
    expect(v.incident.evidence.filter((e) => e.kind === 'ALERT')).toHaveLength(1);
  });

  it('concurrent first alerts with different delivery ids still produce exactly one incident', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => incidents.ingest(alert({ alertId: `A-${n}` }))),
    );
    expect(new Set(results.map((r) => r.incidentId)).size).toBe(1);
    expect((await incidents.list(await actor(IC), { openOnly: true, limit: 50 })).items).toHaveLength(1);
    expect((await incidents.get(await actor(IC), results[0]!.incidentId!)).incident.alertCount).toBe(4);
  });

  it('after the incident is closed, a new firing opens a new incident', async () => {
    const first = await incidents.ingest(alert());
    await incidents.dismiss(await actor(IC), first.incidentId!, 1, 'Synthetic test alert, not real');
    const again = await incidents.ingest(alert({ alertId: 'ALERT-600' }));
    expect(again.incidentId).not.toBe(first.incidentId);
    expect(again.merged).toBe(false);
  });
});

describe('governance (Scenario 5) and validation', () => {
  it('a viewer cannot declare or triage; refusals are audited', async () => {
    const viewer = await actor(VIEWER);
    await expect(
      incidents.declare(viewer, {
        title: 'Nope nope',
        description: '',
        serviceIds: ['booking-api'],
        severity: 'P1',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const { incidentId } = await incidents.ingest(alert());
    await expect(incidents.triage(viewer, incidentId!, 1, 'P1', IC)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(store.audit.filter((a) => a.outcome === 'DENIED')).toHaveLength(2);
  });

  it('the commander must hold the INCIDENT_COMMANDER role', async () => {
    const { incidentId } = await incidents.ingest(alert());
    await expect(incidents.triage(await actor(IC), incidentId!, 1, 'P1', QA)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('stale versions are rejected', async () => {
    const { incidentId } = await incidents.ingest(alert());
    await incidents.ingest(alert({ alertId: 'ALERT-2' })); // merge bumps the version to 2
    await expect(incidents.triage(await actor(IC), incidentId!, 1, 'P1', IC)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('alerts for unregistered services are kept and flagged for admin review (not dropped)', async () => {
    const r = await incidents.ingest(alert({ service: 'payments-gateway', fingerprint: 'pg' }));
    const v = await incidents.get(await actor(IC), r.incidentId!);
    expect(v.incident.serviceIds).toEqual(['unknown-payments-gateway']);
    expect(v.incident.description).toMatch(/needs admin review/);
  });

  it('resolved alerts and health signals become evidence on open incidents; no open incident => ignored', async () => {
    expect(
      (await incidents.ingest(envelope('HealthSignal', { service: 'booking-api', healthy: true }))).status,
    ).toBe('ignored');
    const { incidentId } = await incidents.ingest(alert());
    await incidents.ingest(alert({ status: 'RESOLVED', alertId: 'ALERT-500' }));
    await incidents.ingest(
      envelope('HealthSignal', { service: 'booking-api', healthy: true, summary: 'p99 back to 180ms' }),
    );
    const v = await incidents.get(await actor(IC), incidentId!);
    expect(v.incident.evidence.filter((e) => e.kind === 'HEALTH_SIGNAL')).toHaveLength(2);
  });

  it('simulator actions are audited with actor type "simulator"', async () => {
    const { incidentId } = await incidents.ingest(alert());
    const timeline = await incidents.timeline(await actor(IC), incidentId!);
    expect(timeline[0]).toMatchObject({
      action: 'incident.declareFromAlert',
      actor: { type: 'simulator' },
      outcome: 'SUCCESS',
    });
  });

  it('a failure during processing releases the delivery claim so a retry is processed', async () => {
    store.failNextCommit = true;
    const e = alert({}, 'retry-me');
    await expect(incidents.ingest(e)).rejects.toThrow();
    expect((await incidents.ingest(e)).status).toBe('accepted');
  });
});

describe('crash recovery', () => {
  it('a dedup pointer left behind by a crashed creator is taken over', async () => {
    const { dedupKey } = await import('../../src/modules/incident/domain/dedup');
    const key = dedupKey({
      source: 'SIMULATOR',
      alertId: 'ALERT-500',
      fingerprint: 'booking-api-5xx',
      serviceId: 'booking-api',
    });
    await kv.set(`dedup:incident:${key}`, { incidentId: 'never-created' });
    const r = await incidents.ingest(alert());
    expect(r).toMatchObject({ status: 'accepted', merged: false });
    expect(r.incidentId).not.toBe('never-created');
  });
});
