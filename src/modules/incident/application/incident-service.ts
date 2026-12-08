/**
 * Incident Intelligence application service (docs/specifications/incident-intelligence.md).
 * - Manual commands (declare, triage, evidence, cause decisions, dismissal): authorized per user.
 * - Ingestion (alerts, deployments, health and evidence events): authenticated by HMAC before reaching
 *   this service, and processed idempotently (at-least-once senders).
 */
import type { DeclareIncidentInput, IncidentEvidenceInput } from '../../../contracts/incident';
import type {
  DeploymentIngestEvent,
  IncidentIngestionEvent,
  IngestionEvent,
  MonitoringAlertEvent,
} from '../../../contracts/ingestion';
import type { CommandRunner } from '../../../platform/application/command-runner';
import { AUDIT_ENTITY, type AuditRecord } from '../../../platform/audit/audit-record';
import { assertAuthorized, authorize, type Action } from '../../../platform/authorization/authorize';
import { SIMULATOR_ACTOR, type ActorContext } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type { AlertSignal } from '../../../platform/configuration/schema';
import type { AnyNewEvent } from '../../../platform/events/registry';
import { allowedCommands } from '../../../platform/workflow/engine';
import { incidentMachine, type IncidentState } from '../../../platform/workflow/machines';
import type {
  Clock,
  EntityQuery,
  EntityRecord,
  EntityWrite,
  IdGenerator,
  KeyValueStore,
  TransactionalStore,
} from '../../../shared/ports';
import { AppError } from '../../../shared/result';
import { sanitizeText } from '../../../shared/text';
import { applyDeploymentPhase } from '../../release/domain/release';
import type { Release } from '../../release/domain/types';
import { RELEASE_ENTITY, toReleaseRecord } from '../../release/application/release-service';
import { correlate } from '../domain/correlation';
import { dedupKey } from '../domain/dedup';
import { DEMO_INCIDENT_KEY } from '../../../platform/demo/keys';
import * as domain from '../domain/incident';
import { rankEvidence, type RankedEvidence } from '../domain/ranking';
import { affectedServices, dependenciesOf, mapSeverity } from '../domain/severity';
import type { DeploymentChanges, DeploymentRecord, Incident, IncidentEvidence } from '../domain/types';

/** Pipeline-supplied change text is untrusted: sanitized (secrets redacted, bounded) before storage. */
function sanitizeChanges(c: NonNullable<DeploymentIngestEvent['data']['changes']>): DeploymentChanges {
  return {
    pullRequests: c.pullRequests.map((p) => ({
      id: p.id,
      title: sanitizeText(p.title, 200),
      ...(p.url ? { url: p.url } : {}),
      ...(p.author ? { author: sanitizeText(p.author, 100) } : {}),
      ...(p.repository ? { repository: p.repository } : {}),
    })),
    commits: c.commits.map((x) => ({ sha: x.sha, message: sanitizeText(x.message, 200) })),
    migrations: c.migrations.map((m) => ({
      id: m.id,
      description: sanitizeText(m.description, 300),
      reversible: m.reversible,
    })),
  };
}

export const INCIDENT_ENTITY = 'incidents';
/** Postmortems are owned by Continuous Learning; closing an incident checks the publication status. */
export const POSTMORTEM_ENTITY = 'postmortems';
export const DEPLOYMENT_ENTITY = 'deployments';
const INGEST_CLAIM_TTL = 7 * 24 * 3600;
const MAX_RECORRELATE = 10;
const MERGE_RETRIES = 6;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type NewEvt = Omit<AnyNewEvent, 'correlationId' | 'actor'>;

/** Optional hook: response-task planning contributed to every incident command's unit of work (Team Orchestrator). */
export interface TaskPlanner {
  planFor(
    incident: Incident,
    active: ActiveConfiguration,
  ): Promise<{ writes: EntityWrite[]; events: NewEvt[] }>;
}

export interface IncidentServiceDeps {
  planner?: TaskPlanner;
  runner: CommandRunner;
  store: TransactionalStore;
  query: EntityQuery;
  kv: KeyValueStore;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  clock: Clock;
  ids: IdGenerator;
}

export type IncidentAction =
  | 'triage'
  | 'startInvestigation'
  | 'addEvidence'
  | 'decideCause'
  | 'dismiss'
  | 'skipMitigation'
  | 'confirmRestoration'
  | 'close'
  | 'reopen'
  | 'collectTelemetry';

export interface IncidentView {
  incident: Incident;
  rankedEvidence: RankedEvidence[];
  allowedActions: IncidentAction[];
  serviceNames: Record<string, string>;
  commanderCandidates: string[];
  relatedDeployments: DeploymentRecord[];
  /** Recovery checks the current user may submit (server-computed; the server re-checks on submit). */
  submittableChecks: string[];
}

export interface IngestResult {
  status: 'accepted' | 'duplicate' | 'ignored';
  type: IngestionEvent['type'];
  incidentId?: string;
  merged?: boolean;
  detail?: string;
}

export const toIncidentRecord = (i: Incident): EntityRecord<Incident> => ({
  version: i.version,
  updatedAt: i.updatedAt,
  payload: i,
  status: i.status,
  severity: i.severity,
  open: i.status === 'CLOSED' ? 'no' : 'yes',
  primaryServiceId: i.serviceIds[0] ?? '',
});

const ref = (i: Incident) => ({ incidentId: i.id, title: i.title });
const evt = (
  key: NewEvt['key'],
  aggregateType: string,
  aggregateId: string,
  version: number,
  payload: unknown,
): NewEvt => ({ key, aggregateType, aggregateId, aggregateVersion: version, payload }) as NewEvt;

export class IncidentService {
  constructor(private readonly deps: IncidentServiceDeps) {}

  // ================= queries =================

  async formOptions(actor: ActorContext) {
    assertAuthorized(actor, 'incident.list');
    const active = await this.deps.config.getActive();
    return {
      configured: active !== undefined,
      services: (active?.config.services ?? []).map((s) => ({ id: s.id, name: s.name, tier: s.tier })),
      canDeclare: authorize(actor, 'incident.declare').allowed,
    };
  }

  async list(
    actor: ActorContext,
    o: { status?: IncidentState; openOnly: boolean; cursor?: string; limit: number },
  ) {
    assertAuthorized(actor, 'incident.list');
    const page = await this.deps.query.list<Incident>(INCIDENT_ENTITY, {
      index: o.status ? 'by-status-updated' : o.openOnly ? 'by-open-updated' : 'by-updated',
      ...(o.status ? { partition: [o.status] } : o.openOnly ? { partition: ['yes'] } : {}),
      limit: o.limit,
      sort: 'DESC',
      ...(o.cursor ? { cursor: o.cursor } : {}),
    });
    return {
      items: page.items.map(({ payload: i }) => ({
        id: i.id,
        title: i.title,
        severity: i.severity,
        status: i.status,
        classification: i.classification,
        serviceIds: i.serviceIds,
        alertCount: i.alertCount,
        detectedAt: i.detectedAt,
        updatedAt: i.updatedAt,
      })),
      cursor: page.cursor ?? null,
    };
  }

  async get(actor: ActorContext, incidentId: string): Promise<IncidentView> {
    assertAuthorized(actor, 'incident.get');
    const [incident, active] = await Promise.all([this.load(incidentId), this.deps.config.getActive()]);
    const view = this.view(actor, incident, active);
    const refs = incident.suspectedCauses
      .filter((c) => c.type === 'DEPLOYMENT' && c.ref)
      .map((c) => c.ref as string);
    const recs = await Promise.all(
      refs.map((r) => this.deps.store.getEntity<DeploymentRecord>(DEPLOYMENT_ENTITY, r)),
    );
    view.relatedDeployments = recs.flatMap((r) => (r ? [r.payload] : []));
    return view;
  }

  async timeline(actor: ActorContext, incidentId: string): Promise<AuditRecord[]> {
    assertAuthorized(actor, 'incident.get');
    assertAuthorized(actor, 'audit.listForTarget');
    await this.load(incidentId);
    const page = await this.deps.query.list<AuditRecord>(AUDIT_ENTITY, {
      index: 'by-correlation-at',
      partition: [`incident:${incidentId}`],
      limit: 50,
      sort: 'DESC',
    });
    return page.items.map((i) => i.payload);
  }

  async deploymentsForRelease(releaseId: string): Promise<DeploymentRecord[]> {
    const page = await this.deps.query.list<DeploymentRecord>(DEPLOYMENT_ENTITY, {
      index: 'by-release-updated',
      partition: [releaseId],
      limit: 20,
      sort: 'DESC',
    });
    return page.items.map((i) => i.payload);
  }

  // ================= manual commands =================

  async declare(actor: ActorContext, input: DeclareIncidentInput): Promise<IncidentView> {
    const id = this.deps.ids.next();
    return this.deps.runner.execute(
      {
        actor,
        action: 'incident.declare',
        targetType: 'Incident',
        targetId: id,
        correlationId: `incident:${id}`,
      },
      async () => {
        assertAuthorized(actor, 'incident.declare');
        const active = await this.requireConfig();
        this.assertKnownServices(active, input.serviceIds);
        const now = this.deps.clock.now();
        const svc = active.config.services.find((s) => s.id === input.serviceIds[0]);
        let incident = domain.createIncident(
          {
            title: sanitizeText(input.title, 200),
            description: sanitizeText(input.description, 4000),
            severity: input.severity,
            serviceIds: [...new Set(input.serviceIds)],
            affectedServiceIds: affectedServices(active.config.services, input.serviceIds),
            source: 'MANUAL',
            dedupKey: null,
            detectedAt: now.toISOString(),
            businessImpact: {
              tier: svc?.tier ?? null,
              customerFacing: svc?.customerFacing ?? null,
              note: '',
            },
          },
          { id, actorId: actor.accountId, now },
        );
        incident = await this.recorrelate(incident, active);
        const saved = { ...incident, version: 1 };
        return {
          result: this.view(actor, saved, active),
          writes: [this.write(saved, null)],
          events: [
            evt('IncidentDeclared@1', 'Incident', id, 1, {
              ...ref(saved),
              severity: saved.severity,
              serviceIds: saved.serviceIds,
              source: 'MANUAL',
            }),
            this.classifiedEvent(saved),
          ],
          policyVersion: active.version,
        };
      },
    );
  }

  async triage(
    actor: ActorContext,
    incidentId: string,
    v: number,
    severity: Incident['severity'],
    commanderId: string,
  ) {
    return this.command(actor, 'incident.triage', incidentId, v, async (incident, active) => {
      const isCommander = active.config.roleAssignments.some(
        (r) => r.accountId === commanderId && r.roles.includes('INCIDENT_COMMANDER'),
      );
      if (!isCommander) {
        throw new AppError(
          'VALIDATION_ERROR',
          'The selected commander does not hold the INCIDENT_COMMANDER role.',
        );
      }
      const next = domain.triage(incident, { severity, commanderId, now: this.deps.clock.now() });
      return {
        incident: next,
        events: [
          evt('IncidentTriaged@1', 'Incident', next.id, next.version + 1, {
            ...ref(next),
            severity,
            commanderId,
          }),
        ],
      };
    });
  }

  async startInvestigation(actor: ActorContext, incidentId: string, v: number) {
    return this.command(actor, 'incident.startInvestigation', incidentId, v, async (incident) => {
      const next = domain.startInvestigation(incident, this.deps.clock.now());
      return {
        incident: next,
        events: [evt('IncidentInvestigationStarted@1', 'Incident', next.id, next.version + 1, ref(next))],
      };
    });
  }

  async addEvidence(actor: ActorContext, incidentId: string, v: number, input: IncidentEvidenceInput) {
    return this.command(actor, 'incident.addEvidence', incidentId, v, async (incident, active) => {
      if (input.serviceId) this.assertKnownServices(active, [input.serviceId]);
      const now = this.deps.clock.now();
      const evidence: IncidentEvidence = {
        id: this.deps.ids.next(),
        kind: input.kind,
        source: 'USER',
        summary: sanitizeText(input.summary, 2000),
        serviceId: input.serviceId,
        observedAt: input.observedAt ?? now.toISOString(),
        submittedBy: actor.accountId,
        ...(input.stance ? { stance: input.stance } : {}),
      };
      const next = await this.recorrelate(domain.addEvidence(incident, evidence, now), active);
      return {
        incident: next,
        events: [
          evt('IncidentEvidenceAdded@1', 'Incident', next.id, next.version + 1, {
            ...ref(next),
            evidenceId: evidence.id,
            kind: evidence.kind,
          }),
          this.classifiedEvent(next),
        ],
        evidenceRefs: [evidence.id],
      };
    });
  }

  async decideCause(
    actor: ActorContext,
    incidentId: string,
    v: number,
    causeId: string,
    decision: 'CONFIRMED' | 'REJECTED',
    note: string,
  ) {
    return this.command(
      actor,
      decision === 'CONFIRMED' ? 'incident.confirmCause' : 'incident.rejectCause',
      incidentId,
      v,
      async (incident, active) => {
        // IC, or an owner of an observed service (spec: "IC or service owner").
        if (!actor.roles.has('INCIDENT_COMMANDER')) {
          const owners = new Set(
            active.config.services
              .filter((s) => incident.serviceIds.includes(s.id))
              .flatMap((s) => s.ownerAccountIds),
          );
          if (!owners.has(actor.accountId)) {
            throw new AppError('FORBIDDEN', 'Not permitted.', [
              'Only the incident commander or an owner of an affected service can decide causes.',
            ]);
          }
        }
        const decided = domain.decideCause(
          incident,
          causeId,
          decision,
          actor.accountId,
          sanitizeText(note, 1000),
          this.deps.clock.now(),
        );
        const next = await this.recorrelate(decided, active);
        return {
          incident: next,
          events: [
            evt('IncidentCauseDecided@1', 'Incident', next.id, next.version + 1, {
              ...ref(next),
              causeId,
              decision,
            }),
            this.classifiedEvent(next),
          ],
        };
      },
    );
  }

  // ---------------- RecoveryGuard ----------------

  async skipMitigation(actor: ActorContext, incidentId: string, v: number, reason: string) {
    return this.command(actor, 'incident.skipMitigation', incidentId, v, async (incident, active) => {
      const next = domain.skipMitigation(
        incident,
        sanitizeText(reason, 1000),
        active.config.recoveryRequirements[incident.severity],
        this.deps.clock.now(),
        { policies: active.config.recoveryPolicies, configVersion: active.version },
      );
      return { incident: next, events: [this.verificationStartedEvent(next)] };
    });
  }

  /** Submits evidence for one recovery check. Who may submit depends on the check (QA, owner, operations). */
  async submitRecoveryCheck(
    actor: ActorContext,
    incidentId: string,
    v: number,
    input: { checkId: string; outcome: 'PASSED' | 'FAILED'; summary: string; url?: string },
  ) {
    return this.command(actor, 'recovery.submitEvidence', incidentId, v, async (incident, active) => {
      const checkDef = incident.recovery?.checks.find((c) => c.id === input.checkId);
      if (!checkDef) throw new AppError('VALIDATION_ERROR', `Unknown recovery check '${input.checkId}'.`);
      this.assertMaySubmitRecovery(actor, checkDef.requirement, checkDef.serviceId, active);
      domain.assertManualMonitoringAllowed(incident, input.checkId, input.outcome);
      const now = this.deps.clock.now();
      const evidence: IncidentEvidence = {
        id: this.deps.ids.next(),
        kind:
          checkDef.requirement === 'QA_REGRESSION_PASSED'
            ? 'QA_RESULT'
            : checkDef.requirement === 'MONITORING_HEALTHY'
              ? 'HEALTH_SIGNAL'
              : 'MANUAL_NOTE',
        source: 'USER',
        summary: sanitizeText(
          `${input.checkId} ${input.outcome}: ${input.summary}${input.url ? ` (${input.url})` : ''}`,
          1000,
        ),
        serviceId: checkDef.serviceId ?? incident.serviceIds[0] ?? null,
        observedAt: now.toISOString(),
        submittedBy: actor.accountId,
        ref: input.checkId,
      };
      const withEvidence = domain.addEvidence(incident, evidence, now);
      const next = domain.submitRecoveryCheck(
        withEvidence,
        input.checkId,
        input.outcome,
        {
          by: actor.accountId,
          evidenceRef: evidence.id,
          observedAt: now,
          note: sanitizeText(input.summary, 500),
        },
        now,
      );
      return {
        incident: next,
        events: this.recoveryEvents(incident, next, input.checkId, input.outcome),
        evidenceRefs: [evidence.id],
      };
    });
  }

  async confirmRestoration(actor: ActorContext, incidentId: string, v: number) {
    return this.command(actor, 'recovery.confirmRestoration', incidentId, v, async (incident) => {
      const next = domain.confirmRestoration(incident, actor.accountId, this.deps.clock.now());
      return {
        incident: next,
        events: [
          evt('ServiceRestored@1', 'Incident', next.id, next.version + 1, {
            ...ref(next),
            confirmedBy: actor.accountId,
            round: next.recovery?.round ?? 1,
          }),
        ],
      };
    });
  }

  /**
   * Demo reset: closes an incident created by an in-app simulated scenario run. Guards: ADMIN (permission table),
   * demo mode on, and the run marker written by DemoService.runScenario. Real incidents can never be archived.
   */
  async archiveSimulated(actor: ActorContext, incidentId: string) {
    const current = await this.load(incidentId);
    return this.command(
      actor,
      'incident.archiveSimulated',
      incidentId,
      current.version,
      async (incident, active) => {
        if (!active.config.organization.demoMode) {
          throw new AppError('FORBIDDEN', 'Simulated incidents can only be archived in demo mode.');
        }
        if (!(await this.deps.kv.get(DEMO_INCIDENT_KEY(incident.id)))) {
          throw new AppError(
            'FORBIDDEN',
            'Only incidents created by a simulated demo scenario can be archived.',
          );
        }
        const next = domain.archiveSimulated(incident, actor.accountId, this.deps.clock.now());
        return {
          incident: next,
          events: [
            evt('IncidentClosed@1', 'Incident', next.id, next.version + 1, {
              ...ref(next),
              reason: 'Demo reset: simulated scenario incident archived (not restored).',
            }),
          ],
        };
      },
    );
  }

  async close(actor: ActorContext, incidentId: string, v: number) {
    return this.command(actor, 'incident.close', incidentId, v, async (incident, active) => {
      if (active.config.postmortemRequiredFor.includes(incident.severity)) {
        const pm = await this.deps.store.getEntity<{ status: string }>(POSTMORTEM_ENTITY, incident.id);
        if (pm?.payload.status !== 'PUBLISHED') {
          throw new AppError(
            'PRECONDITION_FAILED',
            `A published postmortem is required to close a ${incident.severity} incident.`,
          );
        }
      }
      const next = domain.close(incident, this.deps.clock.now());
      return {
        incident: next,
        events: [
          evt('IncidentClosed@1', 'Incident', next.id, next.version + 1, {
            ...ref(next),
            reason: 'Restored and closed',
          }),
        ],
      };
    });
  }

  async reopen(actor: ActorContext, incidentId: string, v: number, reason: string) {
    return this.command(actor, 'incident.reopen', incidentId, v, async (incident) => {
      const clean = sanitizeText(reason, 1000);
      const next = domain.reopen(incident, actor.accountId, clean, this.deps.clock.now());
      return {
        incident: next,
        events: [
          evt('IncidentReopened@1', 'Incident', next.id, next.version + 1, { ...ref(next), reason: clean }),
        ],
      };
    });
  }

  /** CI/QA pipeline result for an incident's regression check (signed QaResult ingestion). */
  async ingestQaForIncident(
    incidentId: string,
    r: { suiteId: string; passed: boolean; total: number; failed: number; url?: string },
  ) {
    const rec = await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, incidentId);
    const incident = rec?.payload;
    if (!incident) return { status: 'ignored' as const, detail: 'Unknown incident.' };
    const check = incident.recovery?.checks.find((c) => c.requirement === 'QA_REGRESSION_PASSED');
    if (incident.status !== 'VERIFYING' || !check || check.status !== 'MISSING') {
      return { status: 'ignored' as const, detail: 'Incident is not awaiting a QA regression result.' };
    }
    const now = this.deps.clock.now();
    const outcome = r.passed ? 'PASSED' : 'FAILED';
    const evidence: IncidentEvidence = {
      id: this.deps.ids.next(),
      kind: 'QA_RESULT',
      source: 'SIMULATOR',
      summary: sanitizeText(
        `Regression suite ${r.suiteId}: ${r.total - r.failed}/${r.total} passed${r.url ? ` (${r.url})` : ''}`,
        500,
      ),
      serviceId: incident.serviceIds[0] ?? null,
      observedAt: now.toISOString(),
      submittedBy: SIMULATOR_ACTOR.accountId,
      ref: check.id,
    };
    const next = domain.submitRecoveryCheck(
      domain.addEvidence(incident, evidence, now),
      check.id,
      outcome,
      {
        by: SIMULATOR_ACTOR.accountId,
        evidenceRef: evidence.id,
        observedAt: now,
        note: `${r.failed} failed`,
      },
      now,
    );
    const saved = { ...next, version: incident.version + 1 };
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'simulator',
        action: 'recovery.submitEvidence',
        targetType: 'Incident',
        targetId: incident.id,
        correlationId: `incident:${incident.id}`,
      },
      async () => ({
        result: null,
        writes: [this.write(saved, incident.version)],
        events: this.recoveryEvents(incident, saved, check.id, outcome),
        evidenceRefs: [evidence.id],
      }),
    );
    return { status: 'accepted' as const, detail: `QA regression ${outcome.toLowerCase()} for incident.` };
  }

  private assertMaySubmitRecovery(
    actor: ActorContext,
    requirement: string,
    serviceId: string | null,
    active: ActiveConfiguration,
  ) {
    if (requirement === 'QA_REGRESSION_PASSED' && !actor.roles.has('QA')) {
      throw new AppError('FORBIDDEN', 'Not permitted.', [
        'QA regression results can only be recorded by QA.',
      ]);
    }
    if (requirement === 'SERVICE_OWNER_CONFIRMED') {
      const owners = active.config.services.find((s) => s.id === serviceId)?.ownerAccountIds ?? [];
      if (!owners.includes(actor.accountId)) {
        throw new AppError('FORBIDDEN', 'Not permitted.', [
          owners.length === 0
            ? `No owner is registered for ${serviceId}. An admin must add ownerAccountIds in the service registry.`
            : `Only a registered owner of ${serviceId} can confirm its recovery.`,
        ]);
      }
    }
    if (
      requirement === 'MONITORING_HEALTHY' &&
      !['OPS', 'DEVOPS', 'DEVELOPER', 'INCIDENT_COMMANDER'].some((r) => actor.roles.has(r as never))
    ) {
      throw new AppError('FORBIDDEN', 'Not permitted.', [
        'Monitoring health can be confirmed by Ops, DevOps, developers or the incident commander.',
      ]);
    }
  }

  private verificationStartedEvent(i: Incident): NewEvt {
    return evt('RecoveryVerificationStarted@1', 'Incident', i.id, i.version + 1, {
      ...ref(i),
      round: i.recovery?.round ?? 1,
      checks: (i.recovery?.checks ?? []).map((c) => c.id),
    });
  }

  private recoveryEvents(
    before: Incident,
    after: Incident,
    checkId: string,
    outcome: 'PASSED' | 'FAILED',
  ): NewEvt[] {
    const v = before.version + 1;
    const events: NewEvt[] = [
      evt('RecoveryEvidenceReceived@1', 'Incident', after.id, v, { ...ref(after), checkId, outcome }),
    ];
    if (after.recovery?.status === 'FAILED') {
      events.push(
        evt('RecoveryVerificationFailed@1', 'Incident', after.id, v, {
          ...ref(after),
          round: after.recovery.round,
          failedChecks: after.recovery.checks.filter((c) => c.status === 'FAILED').map((c) => c.id),
        }),
      );
    }
    return events;
  }

  async dismiss(actor: ActorContext, incidentId: string, v: number, reason: string) {
    return this.command(actor, 'incident.dismiss', incidentId, v, async (incident) => {
      const clean = sanitizeText(reason, 1000);
      const next = domain.dismiss(incident, actor.accountId, clean, this.deps.clock.now());
      return {
        incident: next,
        events: [
          evt('IncidentClosed@1', 'Incident', next.id, next.version + 1, { ...ref(next), reason: clean }),
        ],
      };
    });
  }

  // ================= ingestion (HMAC-authenticated) =================

  async ingest(event: IncidentIngestionEvent): Promise<IngestResult> {
    const claimKey = `ingest:${event.source}:${event.id}`;
    const claimed = await this.deps.kv.setIfAbsent(
      claimKey,
      { at: this.deps.clock.now().toISOString() },
      { ttlSeconds: INGEST_CLAIM_TTL },
    );
    if (!claimed) return { status: 'duplicate', type: event.type };
    try {
      switch (event.type) {
        case 'MonitoringAlert':
          return await this.ingestAlert(event);
        case 'DeploymentEvent':
          return await this.ingestDeployment(event);
        case 'HealthSignal':
          return await this.attachToOpenIncidents(event.type, event.data.service, {
            kind: 'HEALTH_SIGNAL',
            summary: `${event.data.healthy ? 'Healthy' : 'Unhealthy'}${event.data.summary ? `: ${event.data.summary}` : ''}`,
            observedAt: event.occurredAt,
            health: event.data.healthy,
          });
        case 'EvidenceEvent':
          return await this.attachToOpenIncidents(event.type, event.data.service, {
            kind: event.data.kind,
            summary: event.data.summary,
            observedAt: event.occurredAt,
          });
      }
    } catch (err) {
      // Release the claim so the sender's retry can be processed (at-least-once delivery).
      await this.deps.kv.delete(claimKey);
      throw err;
    }
  }

  private async ingestAlert(event: MonitoringAlertEvent): Promise<IngestResult> {
    const active = await this.requireConfig();
    const a = event.data;
    if (a.status === 'RESOLVED') {
      return this.attachToOpenIncidents(event.type, a.service, {
        kind: 'HEALTH_SIGNAL',
        summary: `Alert ${a.alertId} resolved: ${a.summary}`,
        observedAt: event.occurredAt,
      });
    }
    const key = dedupKey({
      source: event.source,
      alertId: a.alertId,
      ...(a.fingerprint ? { fingerprint: a.fingerprint } : {}),
      serviceId: a.service,
    });
    const pointerKey = `dedup:incident:${key}`;
    const alert = {
      alertId: a.alertId,
      signal: a.signal,
      serviceId: a.service,
      value: a.value,
      threshold: a.threshold,
      summary: sanitizeText(a.summary, 500),
      receivedAt: event.occurredAt,
    };

    for (let attempt = 0; attempt < MERGE_RETRIES; attempt += 1) {
      const pointer = await this.deps.kv.get<{ incidentId: string }>(pointerKey);
      const existing = pointer
        ? await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, pointer.incidentId)
        : undefined;
      if (pointer && !existing) {
        if (attempt >= MERGE_RETRIES - 2) {
          // The claim was never completed (crashed creator): take it over.
          await this.deps.kv.delete(pointerKey);
          continue;
        }
        // Another delivery claimed the pointer and is still creating the incident: back off briefly.
        await delay(100 * (attempt + 1));
        continue;
      }
      if (existing && existing.payload.status !== 'CLOSED') {
        try {
          const merged = await this.mergeAlertInto(existing.payload, alert);
          return { status: 'accepted', type: event.type, incidentId: merged.id, merged: true };
        } catch (err) {
          if (err instanceof AppError && err.code === 'CONFLICT') continue; // concurrent merge: reload and retry
          throw err;
        }
      }
      // Create a new incident. Claim the pointer first so concurrent first alerts create only one.
      const id = this.deps.ids.next();
      const ttlSeconds = active.config.windows.dedupMinutes * 60;
      const won = existing
        ? (await this.deps.kv.set(pointerKey, { incidentId: id }, { ttlSeconds }), true)
        : await this.deps.kv.setIfAbsent(pointerKey, { incidentId: id }, { ttlSeconds });
      if (!won) continue; // someone else created it: loop and merge
      try {
        await this.createFromAlert(id, key, alert, active);
      } catch (err) {
        await this.deps.kv.delete(pointerKey);
        throw err;
      }
      return { status: 'accepted', type: event.type, incidentId: id, merged: false };
    }
    throw new AppError(
      'CONFLICT',
      'Could not merge the alert after concurrent updates; the sender should retry.',
    );
  }

  private async createFromAlert(
    id: string,
    key: string,
    alert: Incident['alerts'][number],
    active: ActiveConfiguration,
  ): Promise<void> {
    const now = this.deps.clock.now();
    const svc = active.config.services.find((s) => s.id === alert.serviceId);
    const serviceIds = [svc ? alert.serviceId : `unknown-${alert.serviceId}`.slice(0, 41)];
    let incident = domain.createIncident(
      {
        title: `${svc?.name ?? alert.serviceId}: ${alert.signal.replace('_', ' ')} alert`,
        description: svc
          ? alert.summary
          : `${alert.summary} (service not in the registry: needs admin review)`,
        severity: mapSeverity(active.config, { signal: alert.signal, serviceId: alert.serviceId }),
        serviceIds,
        affectedServiceIds: affectedServices(active.config.services, serviceIds),
        source: 'ALERT',
        dedupKey: key,
        detectedAt: alert.receivedAt,
        businessImpact: { tier: svc?.tier ?? null, customerFacing: svc?.customerFacing ?? null, note: '' },
      },
      { id, actorId: SIMULATOR_ACTOR.accountId, now },
    );
    incident = domain.mergeAlert(incident, alert, now);
    incident = domain.addEvidence(incident, this.alertEvidence(alert), now);
    incident = await this.recorrelate(incident, active);
    const saved = { ...incident, version: 1 };
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'simulator',
        action: 'incident.declareFromAlert',
        targetType: 'Incident',
        targetId: id,
        correlationId: `incident:${id}`,
      },
      async () => ({
        result: saved,
        writes: [this.write(saved, null)],
        events: [
          evt('MonitoringAlertReceived@1', 'Incident', id, 1, {
            incidentId: id,
            alertId: alert.alertId,
            serviceId: alert.serviceId,
            signal: alert.signal,
            merged: false,
          }),
          evt('IncidentDeclared@1', 'Incident', id, 1, {
            ...ref(saved),
            severity: saved.severity,
            serviceIds: saved.serviceIds,
            source: 'ALERT',
          }),
          this.classifiedEvent(saved),
        ],
        policyVersion: active.version,
      }),
    );
  }

  private async mergeAlertInto(incident: Incident, alert: Incident['alerts'][number]): Promise<Incident> {
    const next = {
      ...domain.mergeAlert(incident, alert, this.deps.clock.now()),
      version: incident.version + 1,
    };
    return this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'simulator',
        action: 'incident.mergeAlert',
        targetType: 'Incident',
        targetId: incident.id,
        correlationId: `incident:${incident.id}`,
      },
      async () => ({
        result: next,
        writes: [this.write(next, incident.version)],
        events: [
          evt('MonitoringAlertReceived@1', 'Incident', incident.id, next.version, {
            incidentId: incident.id,
            alertId: alert.alertId,
            serviceId: alert.serviceId,
            signal: alert.signal,
            merged: true,
          }),
        ],
        reasons: [`Duplicate alert merged (alert count ${next.alertCount}).`],
      }),
    );
  }

  private async ingestDeployment(event: DeploymentIngestEvent): Promise<IngestResult> {
    const d = event.data;
    const now = this.deps.clock.now();
    const prev = await this.deps.store.getEntity<DeploymentRecord>(DEPLOYMENT_ENTITY, d.deploymentId);
    const releaseRec = d.releaseId
      ? await this.deps.store.getEntity<Release>(RELEASE_ENTITY, d.releaseId)
      : undefined;
    const release = releaseRec?.payload;

    // Governance signal: a deployment whose release was not APPROVED when it started (or is not registered).
    const approvedAtStart =
      !!release &&
      (d.phase === 'STARTED'
        ? release.status === 'APPROVED'
        : ['APPROVED', 'DEPLOYING', 'MONITORING', 'FAILED'].includes(release.status));
    const unapproved = prev ? prev.payload.unapproved : !approvedAtStart;
    const record: DeploymentRecord = {
      deploymentId: d.deploymentId,
      releaseId: d.releaseId ?? null,
      serviceId: d.service,
      version: d.version,
      phase: d.phase,
      startedAt: d.phase === 'STARTED' ? event.occurredAt : (prev?.payload.startedAt ?? null),
      completedAt: d.phase === 'COMPLETED' ? event.occurredAt : (prev?.payload.completedAt ?? null),
      unapproved,
      source: 'SIMULATOR',
      environment: d.environment ?? prev?.payload.environment ?? 'production',
      ...((d.changes ?? prev?.payload.changes)
        ? { changes: d.changes ? sanitizeChanges(d.changes) : (prev?.payload.changes as DeploymentChanges) }
        : {}),
    };
    const nextRelease = release ? applyDeploymentPhase(release, d.phase, now) : null;
    const writes: EntityWrite[] = [
      {
        entityName: DEPLOYMENT_ENTITY,
        key: d.deploymentId,
        record: {
          version: (prev?.version ?? 0) + 1,
          updatedAt: now.toISOString(),
          payload: record,
          serviceId: record.serviceId,
          releaseId: record.releaseId ?? 'none',
          // Forge rejects empty-string attribute values (UNPROCESSABLE_ENTITY, verified on site): omit instead.
          ...(record.completedAt ? { completedAt: record.completedAt } : {}),
        },
        expectedVersion: prev ? prev.version : null,
      },
    ];
    const events: NewEvt[] = [
      evt(
        (
          {
            STARTED: 'DeploymentStarted@1',
            COMPLETED: 'DeploymentCompleted@1',
            FAILED: 'DeploymentFailed@1',
            ROLLED_BACK: 'DeploymentRolledBack@1',
          } as const
        )[d.phase],
        'Deployment',
        d.deploymentId,
        (prev?.version ?? 0) + 1,
        {
          deploymentId: d.deploymentId,
          serviceId: d.service,
          releaseId: record.releaseId,
          version: d.version,
          unapproved: record.unapproved,
        },
      ),
    ];
    if (release && releaseRec && nextRelease) {
      const saved = { ...nextRelease, version: release.version + 1 };
      writes.push({
        entityName: RELEASE_ENTITY,
        key: release.id,
        record: toReleaseRecord(saved),
        expectedVersion: release.version,
      });
      events.push(
        evt('ReleaseDeploymentStateChanged@1', 'Release', release.id, saved.version, {
          releaseId: release.id,
          name: release.name,
          deploymentId: d.deploymentId,
          from: release.status,
          to: saved.status,
        }),
      );
    }
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'simulator',
        action: `deployment.${d.phase.toLowerCase()}`,
        targetType: 'Deployment',
        targetId: d.deploymentId,
        correlationId: record.releaseId ? `release:${record.releaseId}` : `deployment:${d.deploymentId}`,
      },
      async () => ({
        result: null,
        writes,
        events,
        reasons: record.unapproved
          ? ['Deployment of a release that is not approved (governance signal).']
          : [],
      }),
    );

    // Out-of-order handling: a deployment that arrives after the alert still gets correlated.
    if (d.phase === 'COMPLETED') await this.recorrelateOpenIncidents([d.service], [record]);
    return {
      status: 'accepted',
      type: event.type,
      detail: record.unapproved ? 'unapproved deployment recorded' : 'deployment recorded',
    };
  }

  private async attachToOpenIncidents(
    type: IngestionEvent['type'],
    serviceId: string,
    e: { kind: IncidentEvidence['kind']; summary: string; observedAt: string; health?: boolean },
  ): Promise<IngestResult> {
    const active = await this.requireConfig();
    const open = await this.openIncidentsAffecting([serviceId], active);
    if (open.length === 0)
      return { status: 'ignored', type, detail: 'No open incident affects this service.' };
    for (const incident of open.slice(0, MAX_RECORRELATE)) {
      const evidence: IncidentEvidence = {
        id: this.deps.ids.next(),
        kind: e.kind,
        source: 'SIMULATOR',
        summary: sanitizeText(e.summary, 500),
        serviceId,
        observedAt: e.observedAt,
        submittedBy: SIMULATOR_ACTOR.accountId,
      };
      let next = await this.recorrelate(
        domain.addEvidence(incident, evidence, this.deps.clock.now()),
        active,
      );
      const recoveryEvents: NewEvt[] = [];
      // RecoveryGuard: a health signal for an observed service counts toward MONITORING_HEALTHY while verifying.
      const monitoring = next.recovery?.checks.find((c) => c.requirement === 'MONITORING_HEALTHY');
      // With a recovery policy, health signals become metric samples instead (Recovery Verification Engine).
      if (
        e.health !== undefined &&
        !next.recovery?.monitor &&
        next.status === 'VERIFYING' &&
        monitoring?.status === 'MISSING' &&
        next.serviceIds.includes(serviceId)
      ) {
        try {
          const outcome = e.health ? 'PASSED' : 'FAILED';
          const before = next;
          next = domain.submitRecoveryCheck(
            next,
            monitoring.id,
            outcome,
            {
              by: SIMULATOR_ACTOR.accountId,
              evidenceRef: evidence.id,
              observedAt: new Date(e.observedAt),
              note: evidence.summary,
            },
            this.deps.clock.now(),
          );
          recoveryEvents.push(...this.recoveryEvents(before, next, monitoring.id, outcome));
        } catch (err) {
          // Stale health evidence (observed before the mitigation) is kept as evidence but does not satisfy the check.
          if (!(err instanceof AppError && err.code === 'PRECONDITION_FAILED')) throw err;
        }
      }
      const saved = { ...next, version: incident.version + 1 };
      await this.deps.runner.execute(
        {
          actor: SIMULATOR_ACTOR,
          actorType: 'simulator',
          action: 'incident.ingestEvidence',
          targetType: 'Incident',
          targetId: incident.id,
          correlationId: `incident:${incident.id}`,
        },
        async () => ({
          result: null,
          writes: [this.write(saved, incident.version)],
          events: [
            evt('IncidentEvidenceAdded@1', 'Incident', incident.id, saved.version, {
              ...ref(saved),
              evidenceId: evidence.id,
              kind: evidence.kind,
            }),
            this.classifiedEvent(saved),
            ...recoveryEvents,
          ],
          evidenceRefs: [evidence.id],
        }),
      );
    }
    return {
      status: 'accepted',
      type,
      detail: `Attached to ${Math.min(open.length, MAX_RECORRELATE)} open incident(s).`,
    };
  }

  // ================= internals =================

  private async recorrelateOpenIncidents(
    serviceIds: string[],
    fresh: DeploymentRecord[] = [],
  ): Promise<void> {
    const active = await this.deps.config.getActive();
    if (!active) return;
    for (const incident of (await this.openIncidentsAffecting(serviceIds, active)).slice(
      0,
      MAX_RECORRELATE,
    )) {
      const next = await this.recorrelate(incident, active, fresh);
      if (JSON.stringify(next.suspectedCauses) === JSON.stringify(incident.suspectedCauses)) continue;
      const saved = {
        ...next,
        version: incident.version + 1,
        updatedAt: this.deps.clock.now().toISOString(),
      };
      try {
        await this.deps.runner.execute(
          {
            actor: SIMULATOR_ACTOR,
            actorType: 'system',
            action: 'incident.recorrelate',
            targetType: 'Incident',
            targetId: incident.id,
            correlationId: `incident:${incident.id}`,
          },
          async () => ({
            result: null,
            writes: [this.write(saved, incident.version)],
            events: [this.classifiedEvent(saved)],
          }),
        );
      } catch (err) {
        if (!(err instanceof AppError && err.code === 'CONFLICT')) throw err; // a newer update already re-correlated it
      }
    }
  }

  /** Open incidents whose observed services are, or depend on, any of the given services. */
  private async openIncidentsAffecting(
    serviceIds: string[],
    active: ActiveConfiguration,
  ): Promise<Incident[]> {
    const page = await this.deps.query.list<Incident>(INCIDENT_ENTITY, {
      index: 'by-open-updated',
      partition: ['yes'],
      limit: 50,
      sort: 'DESC',
    });
    const fresh = await Promise.all(
      page.items.map((i) => this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, i.payload.id)),
    );
    return fresh
      .map((r) => r?.payload)
      .filter((i): i is Incident => !!i && i.status !== 'CLOSED')
      .filter((i) => {
        const related = new Set([...i.serviceIds, ...dependenciesOf(active.config.services, i.serviceIds)]);
        return serviceIds.some((s) => related.has(s));
      });
  }

  /** `fresh` deployments are merged in by id because index queries are eventually consistent in Forge. */
  private async recorrelate(
    incident: Incident,
    active: ActiveConfiguration,
    fresh: DeploymentRecord[] = [],
  ): Promise<Incident> {
    const candidates = [
      ...new Set([...incident.serviceIds, ...dependenciesOf(active.config.services, incident.serviceIds)]),
    ];
    const deployments = (
      await Promise.all(
        candidates.map((s) =>
          this.deps.query.list<DeploymentRecord>(DEPLOYMENT_ENTITY, {
            index: 'by-service-updated',
            partition: [s],
            limit: 20,
            sort: 'DESC',
          }),
        ),
      )
    ).flatMap((p) => p.items.map((i) => i.payload));
    const byId = new Map([...deployments, ...fresh].map((d) => [d.deploymentId, d]));
    const result = correlate({
      serviceIds: incident.serviceIds,
      detectedAt: incident.detectedAt,
      signals: [...new Set(incident.alerts.map((a) => a.signal))] as AlertSignal[],
      deployments: [...byId.values()],
      evidence: incident.evidence,
      services: active.config.services,
      correlationWindowMinutes: active.config.windows.correlationMinutes,
      previousCauses: incident.suspectedCauses,
    });
    return domain.applyCorrelation(incident, result);
  }

  private async command(
    actor: ActorContext,
    action: Action,
    incidentId: string,
    expectedVersion: number,
    apply: (
      incident: Incident,
      active: ActiveConfiguration,
    ) => Promise<{ incident: Incident; events: NewEvt[]; evidenceRefs?: string[] }>,
  ): Promise<IncidentView> {
    return this.deps.runner.execute(
      {
        actor,
        action,
        targetType: 'Incident',
        targetId: incidentId,
        correlationId: `incident:${incidentId}`,
      },
      async () => {
        assertAuthorized(actor, action);
        const incident = await this.load(incidentId);
        if (incident.version !== expectedVersion) {
          throw new AppError('CONFLICT', 'This incident was changed by someone else. Reload and try again.');
        }
        const active = await this.requireConfig();
        const out = await apply(incident, active);
        const saved = { ...out.incident, version: incident.version + 1 };
        const plan = this.deps.planner
          ? await this.deps.planner.planFor(saved, active)
          : { writes: [], events: [] };
        return {
          result: this.view(actor, saved, active),
          writes: [this.write(saved, incident.version), ...plan.writes],
          events: [...out.events, ...plan.events],
          policyVersion: active.version,
          ...(out.evidenceRefs ? { evidenceRefs: out.evidenceRefs } : {}),
        };
      },
    );
  }

  private classifiedEvent(i: Incident): NewEvt {
    return evt('IncidentClassified@1', 'Incident', i.id, Math.max(1, i.version), {
      ...ref(i),
      classification: i.classification,
      hypotheses: i.suspectedCauses.map((c) => ({ id: c.id, confidence: c.confidence, status: c.status })),
    });
  }

  private alertEvidence(alert: Incident['alerts'][number]): IncidentEvidence {
    return {
      id: this.deps.ids.next(),
      kind: 'ALERT',
      source: 'SIMULATOR',
      summary: `${alert.signal} ${alert.value} (threshold ${alert.threshold}): ${alert.summary}`,
      serviceId: alert.serviceId,
      observedAt: alert.receivedAt,
      submittedBy: SIMULATOR_ACTOR.accountId,
      ref: alert.alertId,
    };
  }

  private view(
    actor: ActorContext,
    incident: Incident,
    active: ActiveConfiguration | undefined,
  ): IncidentView {
    const services = active?.config.services ?? [];
    const can = (a: Action) => authorize(actor, a).allowed;
    const cmds = allowedCommands(incidentMachine, incident.status);
    const open = incident.status !== 'CLOSED';
    const owners = new Set(
      services.filter((s) => incident.serviceIds.includes(s.id)).flatMap((s) => s.ownerAccountIds),
    );
    const allowed: IncidentAction[] = [];
    if (can('incident.triage') && cmds.includes('triage')) allowed.push('triage');
    if (can('incident.startInvestigation') && cmds.includes('startInvestigation'))
      allowed.push('startInvestigation');
    if (can('incident.addEvidence') && open) allowed.push('addEvidence');
    if (
      open &&
      incident.suspectedCauses.some((c) => c.status === 'HYPOTHESIS') &&
      (actor.roles.has('INCIDENT_COMMANDER') || (can('incident.confirmCause') && owners.has(actor.accountId)))
    ) {
      allowed.push('decideCause');
    }
    if (can('incident.dismiss') && cmds.includes('dismissAsFalsePositive')) allowed.push('dismiss');
    if (can('incident.skipMitigation') && cmds.includes('noMitigationNeeded')) allowed.push('skipMitigation');
    if (
      can('recovery.confirmRestoration') &&
      incident.status === 'VERIFYING' &&
      incident.recovery?.status === 'READY'
    ) {
      allowed.push('confirmRestoration');
    }
    if (can('incident.close') && cmds.includes('close')) allowed.push('close');
    if (can('incident.reopen') && cmds.includes('reopen')) allowed.push('reopen');
    const monitor = incident.recovery?.monitor;
    if (
      active?.config.organization.demoMode &&
      can('recovery.collectTelemetry') &&
      monitor &&
      (incident.status === 'VERIFYING' || (incident.status === 'RESTORED' && !!monitor.restoredAt))
    ) {
      allowed.push('collectTelemetry');
    }
    const submittableChecks =
      incident.status === 'VERIFYING' && can('recovery.submitEvidence')
        ? (incident.recovery?.checks ?? [])
            .filter((c) => c.status === 'MISSING')
            // Policy-driven: MONITORING_HEALTHY cannot be passed by hand while a recovery monitor decides it.
            .filter((c) => !(c.requirement === 'MONITORING_HEALTHY' && incident.recovery?.monitor))
            .filter((c) => {
              try {
                if (active) this.assertMaySubmitRecovery(actor, c.requirement, c.serviceId, active);
                return !!active;
              } catch {
                return false;
              }
            })
            .map((c) => c.id)
        : [];

    return {
      incident,
      rankedEvidence: rankEvidence(incident.evidence, {
        serviceIds: incident.serviceIds,
        affectedServiceIds: incident.affectedServiceIds,
        detectedAt: incident.detectedAt,
        services,
      }),
      allowedActions: allowed,
      serviceNames: Object.fromEntries(services.map((s) => [s.id, s.name])),
      commanderCandidates: (active?.config.roleAssignments ?? [])
        .filter((r) => r.roles.includes('INCIDENT_COMMANDER'))
        .map((r) => r.accountId),
      relatedDeployments: [],
      submittableChecks,
    };
  }

  private assertKnownServices(active: ActiveConfiguration, serviceIds: string[]) {
    const known = new Set(active.config.services.map((s) => s.id));
    const unknown = serviceIds.filter((s) => !known.has(s));
    if (unknown.length > 0)
      throw new AppError('VALIDATION_ERROR', `Unknown services: ${unknown.join(', ')}.`);
  }

  private async load(incidentId: string): Promise<Incident> {
    const rec = await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, incidentId);
    if (!rec) throw new AppError('NOT_FOUND', 'Incident not found.');
    return rec.payload;
  }

  private async requireConfig(): Promise<ActiveConfiguration> {
    const active = await this.deps.config.getActive();
    if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured yet.');
    return active;
  }

  private write(incident: Incident, previousVersion: number | null): EntityWrite {
    return {
      entityName: INCIDENT_ENTITY,
      key: incident.id,
      record: toIncidentRecord(incident),
      expectedVersion: previousVersion,
    };
  }
}
