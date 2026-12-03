/**
 * Mitigation Management application service (docs/specifications/mitigation.md).
 * AI and the app never execute changes: humans approve and execute, and the app records decisions and evidence.
 */
import type { CommandRunner } from '../../../platform/application/command-runner';
import {
  assertAuthorized,
  assertMayAttempt,
  authorize,
  type Action,
} from '../../../platform/authorization/authorize';
import { SIMULATOR_ACTOR, type ActorContext } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type {
  Clock,
  EntityQuery,
  EntityRecord,
  EntityWrite,
  IdGenerator,
  TransactionalStore,
} from '../../../shared/ports';
import { AppError } from '../../../shared/result';
import { sanitizeText } from '../../../shared/text';
import { resolveTransition } from '../../../platform/workflow/engine';
import { incidentMachine } from '../../../platform/workflow/machines';
import {
  DEPLOYMENT_ENTITY,
  INCIDENT_ENTITY,
  toIncidentRecord,
  type NewEvt,
} from '../../incident/application/incident-service';
import * as incidentDomain from '../../incident/domain/incident';
import type { DeploymentRecord, Incident, IncidentEvidence } from '../../incident/domain/types';
import { taskWrite, tasksPlannedEvent } from '../../orchestration/application/orchestration-service';
import { planMitigationTask } from '../../orchestration/domain/tasks';
import { RELEASE_ENTITY } from '../../release/application/release-service';
import type { Release } from '../../release/domain/types';
import * as domain from '../domain/mitigation';
import type { MitigationProposal, MitigationType } from '../domain/mitigation';

export const MITIGATION_ENTITY = 'mitigations';

const toRecord = (m: MitigationProposal): EntityRecord<MitigationProposal> => ({
  version: m.version,
  updatedAt: m.updatedAt,
  payload: m,
  incidentId: m.incidentId,
  status: m.status,
});

const ref = (m: MitigationProposal) => ({ mitigationId: m.id, incidentId: m.incidentId, type: m.type });
const evt = (key: NewEvt['key'], m: MitigationProposal, payload: unknown): NewEvt =>
  ({ key, aggregateType: 'Mitigation', aggregateId: m.id, aggregateVersion: m.version, payload }) as NewEvt;

export type MitigationAction = 'approve' | 'reject' | 'cancel' | 'startExecution' | 'recordExecution';
export interface MitigationView {
  proposal: MitigationProposal;
  remainingRoles: string[];
  allowedActions: MitigationAction[];
}

export interface MitigationServiceDeps {
  runner: CommandRunner;
  store: TransactionalStore;
  query: EntityQuery;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  clock: Clock;
  ids: IdGenerator;
}

export class MitigationService {
  constructor(private readonly deps: MitigationServiceDeps) {}

  async listForIncident(actor: ActorContext, incidentId: string): Promise<MitigationView[]> {
    assertAuthorized(actor, 'incident.get');
    const incident = await this.loadIncident(incidentId);
    const hash = domain.incidentStateHash(incident);
    const now = this.deps.clock.now();
    const page = await this.deps.query.list<MitigationProposal>(MITIGATION_ENTITY, {
      index: 'by-incident-updated',
      partition: [incidentId],
      limit: 20,
      sort: 'DESC',
    });
    const fresh = await Promise.all(
      page.items.map((i) => this.deps.store.getEntity<MitigationProposal>(MITIGATION_ENTITY, i.payload.id)),
    );
    return fresh
      .flatMap((r) => (r ? [r.payload] : []))
      .map((p) => this.view(actor, domain.refreshValidity(p, hash, now).proposal, incident));
  }

  async propose(
    actor: ActorContext,
    input: {
      incidentId: string;
      type: MitigationType;
      description: string;
      riskNote: string;
      evidenceRefs: string[];
    },
  ): Promise<MitigationView> {
    const id = this.deps.ids.next();
    return this.deps.runner.execute(
      {
        actor,
        action: 'mitigation.propose',
        targetType: 'Mitigation',
        targetId: id,
        correlationId: `incident:${input.incidentId}`,
      },
      async () => {
        assertAuthorized(actor, 'mitigation.propose');
        const active = await this.requireConfig();
        const incident = await this.loadIncident(input.incidentId);
        if (!['INVESTIGATING', 'MITIGATING'].includes(incident.status)) {
          throw new AppError(
            'PRECONDITION_FAILED',
            `Mitigations can be proposed while investigating or mitigating (incident is ${incident.status}).`,
          );
        }
        const known = new Set(incident.evidence.map((e) => e.id));
        const unknown = input.evidenceRefs.filter((r) => !known.has(r));
        if (unknown.length > 0)
          throw new AppError('VALIDATION_ERROR', `Unknown evidence references: ${unknown.join(', ')}.`);

        const now = this.deps.clock.now();
        const proposal = domain.propose(
          {
            incidentId: incident.id,
            type: input.type,
            description: sanitizeText(input.description, 2000),
            riskNote: sanitizeText(input.riskNote, 1000),
            evidenceRefs: [...new Set(input.evidenceRefs)],
            requiredRoles: [...active.config.approvalPolicy.mitigation[incident.severity]],
            risk: domain.assessMitigationRisk(input.type, {
              migrationIrreversible: await this.migrationIrreversible(incident),
              severity: incident.severity,
            }),
            evidenceHash: domain.incidentStateHash(incident),
            ttlMinutes: active.config.approvalPolicy.approvalTtlMinutes,
          },
          { id, actorId: actor.accountId, now },
        );
        const saved = { ...proposal, version: 1 };
        return {
          result: this.view(actor, saved, incident),
          writes: [this.write(saved, null)],
          events: [
            evt('MitigationProposed@1', saved, {
              ...ref(saved),
              riskLevel: saved.risk.level,
              requiredRoles: saved.requiredRoles,
            }),
          ],
          policyVersion: active.version,
          evidenceRefs: saved.evidenceRefs,
        };
      },
    );
  }

  async approve(actor: ActorContext, mitigationId: string, expectedVersion: number) {
    return this.command(
      actor,
      'mitigation.approve',
      mitigationId,
      expectedVersion,
      async (p, incident, active) => {
        const now = this.deps.clock.now();
        const next = domain.approve(p, {
          accountId: actor.accountId,
          roles: [...actor.roles],
          now,
          currentHash: domain.incidentStateHash(incident),
        });
        const events: NewEvt[] = [
          evt(
            'MitigationApprovalRecorded@1',
            { ...next, version: p.version + 1 },
            {
              ...ref(next),
              approverAccountId: actor.accountId,
              role: next.approvals.at(-1)?.role ?? '',
            },
          ),
        ];
        const writes: EntityWrite[] = [];
        let result = next;
        if (next.status === 'APPROVED') {
          events.push(
            evt(
              'MitigationApproved@1',
              { ...next, version: p.version + 1 },
              { ...ref(next), approverAccountIds: next.approvals.map((a) => a.accountId) },
            ),
          );
          // Incident: INVESTIGATING -> MITIGATING (already MITIGATING when another mitigation was approved first).
          if (resolveTransition(incidentMachine, incident.status, 'mitigationApproved').ok) {
            const inc = {
              ...incident,
              status: 'MITIGATING' as const,
              updatedAt: now.toISOString(),
              version: incident.version + 1,
            };
            writes.push({
              entityName: INCIDENT_ENTITY,
              key: inc.id,
              record: toIncidentRecord(inc),
              expectedVersion: incident.version,
            });
            events.push({
              key: 'IncidentMitigationStateChanged@1',
              aggregateType: 'Incident',
              aggregateId: inc.id,
              aggregateVersion: inc.version,
              payload: { incidentId: inc.id, title: inc.title, from: incident.status, to: inc.status },
            } as NewEvt);
          }
          // Jira execution task (idempotent by stable id).
          const task = planMitigationTask(incident, next, active.config, now);
          if (!(await this.deps.store.getEntity('tasks', task.id))) {
            writes.push(taskWrite({ ...task, version: 1 }, null));
            events.push(tasksPlannedEvent(incident.id, [task.id], incident.version + 1));
          }
          result = { ...next, executionTaskId: task.id };
        }
        return { proposal: result, writes, events };
      },
    );
  }

  async reject(actor: ActorContext, mitigationId: string, expectedVersion: number, reason: string) {
    return this.command(actor, 'mitigation.reject', mitigationId, expectedVersion, async (p) => {
      const clean = sanitizeText(reason, 1000);
      const next = domain.reject(p, actor.accountId, clean, this.deps.clock.now());
      return {
        proposal: next,
        events: [
          evt('MitigationRejected@1', { ...next, version: p.version + 1 }, { ...ref(next), reason: clean }),
        ],
      };
    });
  }

  async cancel(actor: ActorContext, mitigationId: string, expectedVersion: number, reason: string) {
    return this.command(actor, 'mitigation.cancel', mitigationId, expectedVersion, async (p) => {
      if (p.proposedBy !== actor.accountId && !actor.roles.has('INCIDENT_COMMANDER')) {
        throw new AppError('FORBIDDEN', 'Not permitted.', [
          'Only the proposer or the incident commander can cancel a proposal.',
        ]);
      }
      const clean = sanitizeText(reason, 1000);
      const next = domain.cancel(p, actor.accountId, clean, this.deps.clock.now());
      return {
        proposal: next,
        events: [
          evt('MitigationCancelled@1', { ...next, version: p.version + 1 }, { ...ref(next), reason: clean }),
        ],
      };
    });
  }

  async startExecution(actor: ActorContext, mitigationId: string, expectedVersion: number) {
    return this.command(
      actor,
      'mitigation.startExecution',
      mitigationId,
      expectedVersion,
      async (p, incident) => {
        const next = domain.startExecution(
          p,
          actor.accountId,
          domain.incidentStateHash(incident),
          this.deps.clock.now(),
        );
        return {
          proposal: next,
          events: [
            evt(
              'MitigationExecutionStarted@1',
              { ...next, version: p.version + 1 },
              { ...ref(next), executorAccountId: actor.accountId },
            ),
          ],
        };
      },
    );
  }

  async recordExecution(
    actor: ActorContext,
    mitigationId: string,
    expectedVersion: number,
    outcome: 'SUCCESS' | 'FAILURE',
    summary: string,
  ) {
    return this.command(
      actor,
      'mitigation.recordExecution',
      mitigationId,
      expectedVersion,
      async (p, incident, active) =>
        this.applyExecutionResult(
          p,
          incident,
          actor.accountId,
          'USER',
          outcome,
          summary,
          active.config.recoveryRequirements,
        ),
    );
  }

  /** HMAC-authenticated MitigationResult from the simulator or automation (only while EXECUTING). */
  async recordExecutionFromSimulator(e: {
    mitigationId: string;
    outcome: 'SUCCESS' | 'FAILURE';
    summary: string;
  }) {
    const rec = await this.deps.store.getEntity<MitigationProposal>(MITIGATION_ENTITY, e.mitigationId);
    if (!rec) return { status: 'ignored' as const, detail: 'Unknown mitigation.' };
    if (rec.payload.status !== 'EXECUTING')
      return { status: 'ignored' as const, detail: `Mitigation is ${rec.payload.status}, not EXECUTING.` };
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'simulator',
        action: 'mitigation.recordExecution',
        targetType: 'Mitigation',
        targetId: e.mitigationId,
        correlationId: `incident:${rec.payload.incidentId}`,
      },
      async () => {
        const incident = await this.loadIncident(rec.payload.incidentId);
        const active = await this.requireConfig();
        const out = await this.applyExecutionResult(
          rec.payload,
          incident,
          SIMULATOR_ACTOR.accountId,
          'SIMULATOR',
          e.outcome,
          e.summary,
          active.config.recoveryRequirements,
        );
        const saved = { ...out.proposal, version: rec.version + 1 };
        return { result: null, writes: [this.write(saved, rec.version), ...out.writes], events: out.events };
      },
    );
    return {
      status: 'accepted' as const,
      detail: `Mitigation ${e.outcome === 'SUCCESS' ? 'verified' : 'failed'}.`,
    };
  }

  /** Expires stale proposals (persisted). Used by the scheduled reconcile. */
  async expireStale(): Promise<number> {
    const now = this.deps.clock.now();
    let expired = 0;
    for (const status of ['AWAITING_APPROVAL', 'APPROVED'] as const) {
      const page = await this.deps.query.list<MitigationProposal>(MITIGATION_ENTITY, {
        index: 'by-status-updated',
        partition: [status],
        limit: 50,
        sort: 'ASC',
      });
      for (const item of page.items) {
        const rec = await this.deps.store.getEntity<MitigationProposal>(MITIGATION_ENTITY, item.payload.id);
        if (!rec || now.getTime() < Date.parse(rec.payload.expiresAt)) continue;
        const r = domain.refreshValidity(rec.payload, rec.payload.evidenceHash, now);
        if (r.changed !== 'expired') continue;
        const saved = { ...r.proposal, version: rec.version + 1 };
        await this.deps.runner
          .execute(
            {
              actor: SIMULATOR_ACTOR,
              actorType: 'system',
              action: 'mitigation.expire',
              targetType: 'Mitigation',
              targetId: saved.id,
              correlationId: `incident:${saved.incidentId}`,
            },
            async () => ({
              result: null,
              writes: [this.write(saved, rec.version)],
              events: [evt('MitigationExpired@1', saved, ref(saved))],
            }),
          )
          .then(() => (expired += 1))
          .catch(() => undefined);
      }
    }
    return expired;
  }

  // ---------------- internals ----------------

  private async applyExecutionResult(
    p: MitigationProposal,
    incident: Incident,
    actorId: string,
    source: IncidentEvidence['source'],
    outcome: 'SUCCESS' | 'FAILURE',
    summary: string,
    requirements: ActiveConfiguration['config']['recoveryRequirements'],
  ): Promise<{ proposal: MitigationProposal; writes: EntityWrite[]; events: NewEvt[] }> {
    const now = this.deps.clock.now();
    const clean = sanitizeText(summary, 1000);
    const next = domain.recordExecution(p, actorId, outcome, clean, now);
    const evidence: IncidentEvidence = {
      id: this.deps.ids.next(),
      kind: 'MITIGATION_RESULT',
      source,
      summary: `${p.type} ${outcome === 'SUCCESS' ? 'succeeded' : 'failed'}: ${clean}`,
      serviceId: incident.serviceIds[0] ?? null,
      observedAt: now.toISOString(),
      submittedBy: actorId,
      ref: p.id,
    };
    let inc = incidentDomain.addEvidence(incident, evidence, now);
    const command = outcome === 'SUCCESS' ? 'mitigationExecuted' : 'mitigationFailed';
    const moved = resolveTransition(incidentMachine, inc.status, command);
    if (moved.ok) inc = { ...inc, status: moved.data.to };
    if (moved.ok && inc.status === 'VERIFYING') {
      // RecoveryGuard: a successful mitigation starts a verification round (MITIGATION_EXECUTED passes automatically).
      inc = incidentDomain.enterVerification(inc, {
        requirements: requirements[incident.severity],
        verifiedMitigation: { id: p.id, completedAt: now.toISOString() },
        noMitigationReason: null,
        now,
      });
    }
    inc = { ...inc, version: incident.version + 1 };
    const events: NewEvt[] = [
      evt('MitigationExecuted@1', { ...next, version: p.version + 1 }, { ...ref(next), outcome }),
    ];
    if (moved.ok) {
      events.push({
        key: 'IncidentMitigationStateChanged@1',
        aggregateType: 'Incident',
        aggregateId: inc.id,
        aggregateVersion: inc.version,
        payload: { incidentId: inc.id, title: inc.title, from: incident.status, to: inc.status },
      } as NewEvt);
    }
    return {
      proposal: next,
      writes: [
        {
          entityName: INCIDENT_ENTITY,
          key: inc.id,
          record: toIncidentRecord(inc),
          expectedVersion: incident.version,
        },
      ],
      events,
    };
  }

  private async command(
    actor: ActorContext,
    action: Action,
    mitigationId: string,
    expectedVersion: number,
    apply: (
      p: MitigationProposal,
      incident: Incident,
      active: ActiveConfiguration,
    ) => Promise<{ proposal: MitigationProposal; writes?: EntityWrite[]; events: NewEvt[] }>,
  ): Promise<MitigationView> {
    const rec0 = await this.deps.store.getEntity<MitigationProposal>(MITIGATION_ENTITY, mitigationId);
    return this.deps.runner.execute(
      {
        actor,
        action,
        targetType: 'Mitigation',
        targetId: mitigationId,
        correlationId: `incident:${rec0?.payload.incidentId ?? 'unknown'}`,
      },
      async () => {
        assertMayAttempt(actor, action);
        if (!rec0) throw new AppError('NOT_FOUND', 'Mitigation proposal not found.');
        assertAuthorized(actor, action, { createdBy: rec0.payload.proposedBy });
        if (rec0.version !== expectedVersion)
          throw new AppError('CONFLICT', 'This proposal changed. Reload and try again.');
        const active = await this.requireConfig();
        const incident = await this.loadIncident(rec0.payload.incidentId);
        // Lazily apply expiry and invalidation before any command (M2).
        const { proposal: current } = domain.refreshValidity(
          rec0.payload,
          domain.incidentStateHash(incident),
          this.deps.clock.now(),
        );
        const out = await apply(current, incident, active);
        const saved = { ...out.proposal, version: rec0.version + 1 };
        const updatedIncident = out.writes?.find((w) => w.entityName === INCIDENT_ENTITY)?.record.payload as
          Incident | undefined;
        return {
          result: this.view(actor, saved, updatedIncident ?? incident),
          writes: [this.write(saved, rec0.version), ...(out.writes ?? [])],
          events: out.events,
          policyVersion: active.version,
        };
      },
    );
  }

  private view(actor: ActorContext, p: MitigationProposal, incident: Incident): MitigationView {
    const remaining = domain.remainingRoles(p);
    const can = (a: Action) => authorize(actor, a, { createdBy: p.proposedBy }).allowed;
    const allowed: MitigationAction[] = [];
    const fresh = domain.incidentStateHash(incident) === p.evidenceHash;
    if (
      p.status === 'AWAITING_APPROVAL' &&
      fresh &&
      can('mitigation.approve') &&
      !p.approvals.some((a) => a.accountId === actor.accountId) &&
      remaining.some((r) => actor.roles.has(r))
    ) {
      allowed.push('approve');
    }
    if (p.status === 'AWAITING_APPROVAL' && can('mitigation.reject')) allowed.push('reject');
    if (
      ['PROPOSED', 'AWAITING_APPROVAL', 'APPROVED'].includes(p.status) &&
      can('mitigation.cancel') &&
      (p.proposedBy === actor.accountId || actor.roles.has('INCIDENT_COMMANDER'))
    ) {
      allowed.push('cancel');
    }
    if (p.status === 'APPROVED' && fresh && can('mitigation.startExecution')) allowed.push('startExecution');
    if (p.status === 'EXECUTING' && can('mitigation.recordExecution')) allowed.push('recordExecution');
    return { proposal: p, remainingRoles: remaining, allowedActions: allowed };
  }

  /** Looks up the release behind the strongest deployment hypothesis: true / false / null (unknown). */
  private async migrationIrreversible(incident: Incident): Promise<boolean | null> {
    const cause =
      incident.suspectedCauses.find((c) => c.type === 'DEPLOYMENT' && c.status === 'CONFIRMED') ??
      incident.suspectedCauses.find((c) => c.type === 'DEPLOYMENT' && c.status === 'HYPOTHESIS');
    if (!cause?.ref) return null;
    const dep = await this.deps.store.getEntity<DeploymentRecord>(DEPLOYMENT_ENTITY, cause.ref);
    if (!dep?.payload.releaseId) return null;
    const rel = await this.deps.store.getEntity<Release>(RELEASE_ENTITY, dep.payload.releaseId);
    const cp = rel?.payload.changeProfile;
    if (!cp || cp.hasDbMigration === null) return null;
    if (!cp.hasDbMigration) return false;
    return cp.dbMigrationReversible !== true;
  }

  private async loadIncident(id: string): Promise<Incident> {
    const rec = await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, id);
    if (!rec) throw new AppError('NOT_FOUND', 'Incident not found.');
    return rec.payload;
  }

  private async requireConfig(): Promise<ActiveConfiguration> {
    const active = await this.deps.config.getActive();
    if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured yet.');
    return active;
  }

  private write(m: MitigationProposal, previousVersion: number | null): EntityWrite {
    return {
      entityName: MITIGATION_ENTITY,
      key: m.id,
      record: toRecord(m),
      expectedVersion: previousVersion,
    };
  }
}
