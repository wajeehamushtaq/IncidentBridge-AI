/**
 * Continuous Learning application service (docs/specifications/incident-memory.md).
 * Publishing a postmortem closes the loop:
 *   1. per-service incident history is written, so future releases on that service get recurrence risk;
 *   2. prevention actions become Jira tasks, and open ones keep raising release risk until DONE;
 *   3. release requirements become PolicyProposals, which only an admin can activate.
 * Step 1–3 run in applyPublished(), triggered by the PostmortemPublished event (idempotent, safe to repeat).
 */
import type { CommandRunner } from '../../../platform/application/command-runner';
import { AUDIT_ENTITY, type AuditRecord } from '../../../platform/audit/audit-record';
import { assertAuthorized, assertMayAttempt, authorize } from '../../../platform/authorization/authorize';
import { SIMULATOR_ACTOR, type ActorContext } from '../../../platform/authorization/roles';
import type {
  ActiveConfiguration,
  ConfigurationService,
} from '../../../platform/configuration/configuration-service';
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
import { INCIDENT_ENTITY, POSTMORTEM_ENTITY, type NewEvt } from '../../incident/application/incident-service';
import type { Incident } from '../../incident/domain/types';
import type { MitigationProposal } from '../../mitigation/domain/mitigation';
import {
  TASK_ENTITY,
  taskWrite,
  tasksPlannedEvent,
} from '../../orchestration/application/orchestration-service';
import { planPreventionTask, type ResponseTask } from '../../orchestration/domain/tasks';
import type { KvReliabilityHistory } from '../../risk/application/history-store';
import * as domain from '../domain/postmortem';
import type { DraftPatch, PolicyProposal, Postmortem } from '../domain/postmortem';

export const PROPOSAL_ENTITY = 'proposals';
const MITIGATION_ENTITY = 'mitigations';

const pmRecord = (p: Postmortem): EntityRecord<Postmortem> => ({
  version: p.version,
  updatedAt: p.updatedAt,
  payload: p,
  status: p.status,
  publishedAt: p.publishedAt ?? p.updatedAt,
});
const proposalRecord = (p: PolicyProposal): EntityRecord<PolicyProposal> => ({
  version: p.version,
  updatedAt: p.decidedAt ?? p.createdAt,
  payload: p,
  status: p.status,
});

export interface LearningServiceDeps {
  runner: CommandRunner;
  store: TransactionalStore;
  query: EntityQuery;
  history: KvReliabilityHistory;
  config: Pick<ConfigurationService, 'getActive' | 'activateDerived'>;
  clock: Clock;
  ids: IdGenerator;
}

export interface PostmortemView {
  postmortem: Postmortem | null;
  canGenerate: boolean;
  canEdit: boolean;
  canPublish: boolean;
  similar: ReturnType<typeof domain.findSimilar>;
  recurring: ReturnType<typeof domain.recurringPatterns>;
  allowedTags: string[];
  services: { id: string; name: string }[];
}

export class LearningService {
  constructor(private readonly deps: LearningServiceDeps) {}

  // ---------------- postmortems ----------------

  async get(actor: ActorContext, incidentId: string): Promise<PostmortemView> {
    assertAuthorized(actor, 'incident.get');
    const [incident, rec, active, published] = await Promise.all([
      this.loadIncident(incidentId),
      this.deps.store.getEntity<Postmortem>(POSTMORTEM_ENTITY, incidentId),
      this.deps.config.getActive(),
      this.published(),
    ]);
    const pm = rec?.payload ?? null;
    const tags = pm?.tags.length ? pm.tags : [];
    const relevant = published.filter((p) => p.serviceIds.some((s) => incident.serviceIds.includes(s)));
    return {
      postmortem: pm,
      canGenerate:
        !pm &&
        ['RESTORED', 'CLOSED'].includes(incident.status) &&
        authorize(actor, 'postmortem.edit').allowed,
      canEdit: pm?.status === 'DRAFT' && authorize(actor, 'postmortem.edit').allowed,
      canPublish: pm?.status === 'DRAFT' && authorize(actor, 'postmortem.publish').allowed,
      similar: domain.findSimilar({ id: incidentId, serviceIds: incident.serviceIds, tags }, published),
      recurring: domain.recurringPatterns(relevant, this.deps.clock.now()),
      allowedTags: active?.config.tags ?? [],
      services: (active?.config.services ?? []).map((s) => ({ id: s.id, name: s.name })),
    };
  }

  async generateDraft(actor: ActorContext, incidentId: string): Promise<PostmortemView> {
    await this.deps.runner.execute(
      {
        actor,
        action: 'postmortem.generate',
        targetType: 'Postmortem',
        targetId: incidentId,
        correlationId: `incident:${incidentId}`,
      },
      async () => {
        assertAuthorized(actor, 'postmortem.edit');
        const incident = await this.loadIncident(incidentId);
        if (!['RESTORED', 'CLOSED'].includes(incident.status)) {
          throw new AppError('PRECONDITION_FAILED', 'A postmortem is generated after service restoration.');
        }
        if (await this.deps.store.getEntity(POSTMORTEM_ENTITY, incidentId)) {
          throw new AppError('CONFLICT', 'A postmortem already exists for this incident.');
        }
        const [timeline, mitigations] = await Promise.all([
          this.timeline(incidentId),
          this.mitigations(incidentId),
        ]);
        const draft = domain.generateDraft(incident, {
          id: incidentId,
          authorId: actor.accountId,
          now: this.deps.clock.now(),
          timeline,
          mitigations,
        });
        const saved = { ...draft, version: 1 };
        return { result: null, writes: [this.pmWrite(saved, null)], events: [] };
      },
    );
    return this.get(actor, incidentId);
  }

  async update(
    actor: ActorContext,
    incidentId: string,
    expectedVersion: number,
    patch: DraftPatch,
  ): Promise<PostmortemView> {
    await this.pmCommand(actor, 'postmortem.edit', incidentId, expectedVersion, async (pm, active) => {
      const clean: DraftPatch = {
        ...(patch.summary !== undefined ? { summary: sanitizeText(patch.summary, 4000) } : {}),
        ...(patch.impact !== undefined ? { impact: sanitizeText(patch.impact, 2000) } : {}),
        ...(patch.confirmedRootCause !== undefined
          ? { confirmedRootCause: sanitizeText(patch.confirmedRootCause, 2000) }
          : {}),
        ...(patch.contributingFactors !== undefined
          ? { contributingFactors: patch.contributingFactors.map((f) => sanitizeText(f, 500)) }
          : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.preventionActions !== undefined
          ? {
              preventionActions: patch.preventionActions.map((a) => ({
                ...a,
                title: sanitizeText(a.title, 250),
              })),
            }
          : {}),
      };
      return {
        postmortem: domain.updateDraft(pm, clean, {
          allowedTags: active.config.tags,
          allowedServices: active.config.services.map((s) => s.id),
          ids: () => this.deps.ids.next(),
          now: this.deps.clock.now(),
          authorId: actor.accountId,
        }),
        events: [],
      };
    });
    return this.get(actor, incidentId);
  }

  async publish(actor: ActorContext, incidentId: string, expectedVersion: number): Promise<PostmortemView> {
    await this.pmCommand(actor, 'postmortem.publish', incidentId, expectedVersion, async (pm) => {
      const next = domain.publish(pm, actor.accountId, this.deps.clock.now());
      return {
        postmortem: next,
        events: [
          {
            key: 'PostmortemPublished@1',
            aggregateType: 'Postmortem',
            aggregateId: pm.id,
            aggregateVersion: pm.version + 1,
            payload: {
              incidentId: pm.incidentId,
              title: pm.title,
              postmortemId: pm.id,
              tags: next.tags,
              preventionActionIds: next.preventionActions.map((a) => a.id),
            },
          } as NewEvt,
        ],
      };
    });
    return this.get(actor, incidentId);
  }

  /** Side effects of publication (event consumer). Idempotent: history is upserted by id; tasks and proposals use stable ids. */
  async applyPublished(incidentId: string): Promise<{ history: number; tasks: number; proposals: number }> {
    const rec = await this.deps.store.getEntity<Postmortem>(POSTMORTEM_ENTITY, incidentId);
    const active = await this.deps.config.getActive();
    if (!rec || rec.payload.status !== 'PUBLISHED' || !active) return { history: 0, tasks: 0, proposals: 0 };
    const pm = rec.payload;

    // 1. History (closes the loop with ReleaseGuard)
    for (const h of domain.historyFor(pm)) {
      await this.deps.history.record(h.serviceId, {
        incidents: [h.incident],
        preventionActions: h.preventionActions,
      });
    }

    // 2. Prevention tasks (stable ids)
    const writes: EntityWrite[] = [];
    const newTaskIds: string[] = [];
    let updatedActions = pm.preventionActions;
    for (const a of pm.preventionActions) {
      const task = planPreventionTask(pm, a, active.config, this.deps.clock.now());
      if (!(await this.deps.store.getEntity(TASK_ENTITY, task.id))) {
        writes.push(taskWrite({ ...task, version: 1 }, null));
        newTaskIds.push(task.id);
      }
      updatedActions = updatedActions.map((x) => (x.id === a.id ? { ...x, taskId: task.id } : x));
    }

    // 3. Policy proposals (stable ids; never auto-activated)
    const proposals = domain.proposalsFrom(pm);
    const newProposals: PolicyProposal[] = [];
    for (const p of proposals) {
      if (!(await this.deps.store.getEntity(PROPOSAL_ENTITY, p.id))) newProposals.push({ ...p, version: 1 });
    }

    const changedPm = updatedActions.some((a, i) => a.taskId !== pm.preventionActions[i]?.taskId);
    if (writes.length === 0 && newProposals.length === 0 && !changedPm) {
      return { history: pm.serviceIds.length, tasks: 0, proposals: 0 };
    }
    const savedPm = {
      ...pm,
      preventionActions: updatedActions,
      version: pm.version + 1,
      updatedAt: this.deps.clock.now().toISOString(),
    };
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'system',
        action: 'postmortem.applyLearning',
        targetType: 'Postmortem',
        targetId: pm.id,
        correlationId: `incident:${pm.incidentId}`,
      },
      async () => ({
        result: null,
        writes: [
          ...(changedPm ? [this.pmWrite(savedPm, pm.version)] : []),
          ...writes,
          ...newProposals.map((p) => ({
            entityName: PROPOSAL_ENTITY,
            key: p.id,
            record: proposalRecord(p),
            expectedVersion: null,
          })),
        ],
        events: [
          ...(newTaskIds.length > 0 ? [tasksPlannedEvent(pm.incidentId, newTaskIds, pm.version + 1)] : []),
          ...updatedActions
            .filter((a) => a.taskId && newTaskIds.includes(a.taskId))
            .map(
              (a) =>
                ({
                  key: 'PreventiveActionCreated@1',
                  aggregateType: 'Postmortem',
                  aggregateId: pm.id,
                  aggregateVersion: pm.version + 1,
                  payload: { incidentId: pm.incidentId, actionId: a.id, taskId: a.taskId },
                }) as NewEvt,
            ),
          ...newProposals.map(
            (p) =>
              ({
                key: 'PolicyProposalCreated@1',
                aggregateType: 'PolicyProposal',
                aggregateId: p.id,
                aggregateVersion: 1,
                payload: { proposalId: p.id, sourceIncidentId: p.sourceIncidentId, gateId: p.gate.id },
              }) as NewEvt,
          ),
        ],
        reasons: [
          `History for ${pm.serviceIds.join(', ')}; ${newTaskIds.length} prevention task(s); ${newProposals.length} policy proposal(s).`,
        ],
      }),
    );
    return { history: pm.serviceIds.length, tasks: newTaskIds.length, proposals: newProposals.length };
  }

  /** Orchestration hook: a prevention task reached DONE in Jira. */
  async onTaskDone(task: ResponseTask): Promise<void> {
    if (task.origin.kind !== 'PREVENTION') return;
    const { actionId } = task.origin;
    const rec = await this.deps.store.getEntity<Postmortem>(POSTMORTEM_ENTITY, task.incidentId);
    if (!rec) return;
    const action = rec.payload.preventionActions.find((a) => a.id === actionId);
    if (!action || action.status === 'DONE') return;
    const pm: Postmortem = {
      ...rec.payload,
      preventionActions: rec.payload.preventionActions.map((a) =>
        a.id === actionId ? { ...a, status: 'DONE' } : a,
      ),
      version: rec.version + 1,
      updatedAt: this.deps.clock.now().toISOString(),
    };
    await this.deps.history.record(action.serviceId, {
      preventionActions: [
        { id: action.id, title: action.title, serviceId: action.serviceId, status: 'DONE' },
      ],
    });
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'system',
        action: 'prevention.complete',
        targetType: 'Postmortem',
        targetId: pm.id,
        correlationId: `incident:${pm.incidentId}`,
      },
      async () => ({
        result: null,
        writes: [this.pmWrite(pm, rec.version)],
        events: [
          {
            key: 'PreventiveActionCompleted@1',
            aggregateType: 'Postmortem',
            aggregateId: pm.id,
            aggregateVersion: pm.version,
            payload: { incidentId: pm.incidentId, actionId, serviceId: action.serviceId },
          } as NewEvt,
        ],
      }),
    );
  }

  /** Open prevention actions from published postmortems (what still raises release risk). */
  async outstandingPrevention(actor: ActorContext, serviceId?: string) {
    assertAuthorized(actor, 'incident.list');
    const published = await this.published();
    return published.flatMap((pm) =>
      pm.preventionActions
        .filter((a) => a.status === 'OPEN' && (!serviceId || a.serviceId === serviceId))
        .map((a) => ({
          actionId: a.id,
          title: { untrusted_text: sanitizeText(a.title, 200) },
          serviceId: a.serviceId,
          fromIncidentId: pm.incidentId,
          jiraTaskId: a.taskId,
          releaseRequirement: a.releaseRequirement,
        })),
    );
  }

  // ---------------- policy proposals (admin) ----------------

  /** Open proposals, plus activated ones whose gate is no longer in the active configuration (can be re-applied). */
  async listProposals(actor: ActorContext): Promise<(PolicyProposal & { gateMissing: boolean })[]> {
    assertAuthorized(actor, 'policyProposal.list');
    const [open, activated, active] = await Promise.all([
      this.deps.query.list<PolicyProposal>(PROPOSAL_ENTITY, {
        index: 'by-status-updated',
        partition: ['PROPOSED'],
        limit: 50,
        sort: 'DESC',
      }),
      this.deps.query.list<PolicyProposal>(PROPOSAL_ENTITY, {
        index: 'by-status-updated',
        partition: ['ACTIVATED'],
        limit: 50,
        sort: 'DESC',
      }),
      this.deps.config.getActive(),
    ]);
    const gates = new Set(active?.config.riskConfig.gates.map((g) => g.id) ?? []);
    return [
      ...open.items.map((i) => ({ ...i.payload, gateMissing: false })),
      ...activated.items
        .map((i) => i.payload)
        .filter((p) => !gates.has(p.gate.id))
        .map((p) => ({ ...p, gateMissing: true })),
    ];
  }

  async activateProposal(actor: ActorContext, proposalId: string, expectedConfigVersion: number) {
    return this.proposalCommand(actor, 'policyProposal.activate', proposalId, async (p, active) => {
      if (active.version !== expectedConfigVersion)
        throw new AppError('CONFLICT', 'The configuration changed. Reload and try again.');
      const next = domain.applyProposalToConfig(active.config, p);
      const version =
        next === active.config
          ? active.version
          : (await this.deps.config.activateDerived(actor, next, active.version, 'policyProposal.activate'))
              .version;
      return {
        ...p,
        status: 'ACTIVATED' as const,
        decidedBy: actor.accountId,
        decidedAt: this.deps.clock.now().toISOString(),
        activatedConfigVersion: version,
      };
    });
  }

  async rejectProposal(actor: ActorContext, proposalId: string, reason: string) {
    return this.proposalCommand(actor, 'policyProposal.reject', proposalId, async (p) => {
      if (reason.trim().length < 10)
        throw new AppError('VALIDATION_ERROR', 'A rejection reason of at least 10 characters is required.');
      return {
        ...p,
        status: 'REJECTED' as const,
        decidedBy: actor.accountId,
        decidedAt: this.deps.clock.now().toISOString(),
        rationale: `${p.rationale} Rejected: ${sanitizeText(reason, 500)}`,
      };
    });
  }

  // ---------------- internals ----------------

  private async proposalCommand(
    actor: ActorContext,
    action: 'policyProposal.activate' | 'policyProposal.reject',
    proposalId: string,
    apply: (p: PolicyProposal, active: ActiveConfiguration) => Promise<PolicyProposal>,
  ): Promise<PolicyProposal> {
    return this.deps.runner.execute(
      {
        actor,
        action,
        targetType: 'PolicyProposal',
        targetId: proposalId,
        correlationId: `proposal:${proposalId}`,
      },
      async () => {
        assertMayAttempt(actor, action);
        const rec = await this.deps.store.getEntity<PolicyProposal>(PROPOSAL_ENTITY, proposalId);
        if (!rec) throw new AppError('NOT_FOUND', 'Policy proposal not found.');
        // AI/system-created proposals: the activator must be a human admin (and Jira admin), never the creator.
        assertAuthorized(actor, action, { createdBy: rec.payload.createdBy });
        const active = await this.deps.config.getActive();
        if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured.');
        // An activated proposal may be re-applied if its gate is no longer in the active configuration.
        const gateMissing = !active.config.riskConfig.gates.some((g) => g.id === rec.payload.gate.id);
        const reapply =
          action === 'policyProposal.activate' && rec.payload.status === 'ACTIVATED' && gateMissing;
        if (rec.payload.status !== 'PROPOSED' && !reapply) {
          throw new AppError('INVALID_TRANSITION', `The proposal is already ${rec.payload.status}.`);
        }
        const next = { ...(await apply(rec.payload, active)), version: rec.version + 1 };
        return {
          result: next,
          writes: [
            {
              entityName: PROPOSAL_ENTITY,
              key: next.id,
              record: proposalRecord(next),
              expectedVersion: rec.version,
            },
          ],
          events: [
            {
              key: 'PolicyProposalDecided@1',
              aggregateType: 'PolicyProposal',
              aggregateId: next.id,
              aggregateVersion: next.version,
              payload: {
                proposalId: next.id,
                decision: next.status === 'ACTIVATED' ? 'ACTIVATED' : 'REJECTED',
                configVersion: next.activatedConfigVersion ?? active.version,
              },
            } as NewEvt,
          ],
          policyVersion: next.activatedConfigVersion ?? active.version,
        };
      },
    );
  }

  private async pmCommand(
    actor: ActorContext,
    action: 'postmortem.edit' | 'postmortem.publish',
    incidentId: string,
    expectedVersion: number,
    apply: (
      pm: Postmortem,
      active: ActiveConfiguration,
    ) => Promise<{ postmortem: Postmortem; events: NewEvt[] }>,
  ) {
    return this.deps.runner.execute(
      {
        actor,
        action,
        targetType: 'Postmortem',
        targetId: incidentId,
        correlationId: `incident:${incidentId}`,
      },
      async () => {
        assertAuthorized(actor, action);
        const rec = await this.deps.store.getEntity<Postmortem>(POSTMORTEM_ENTITY, incidentId);
        if (!rec) throw new AppError('NOT_FOUND', 'No postmortem exists for this incident yet.');
        if (rec.version !== expectedVersion)
          throw new AppError('CONFLICT', 'The postmortem changed. Reload and try again.');
        const active = await this.deps.config.getActive();
        if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured.');
        const out = await apply(rec.payload, active);
        const saved = { ...out.postmortem, version: rec.version + 1 };
        return {
          result: saved,
          writes: [this.pmWrite(saved, rec.version)],
          events: out.events,
          policyVersion: active.version,
        };
      },
    );
  }

  private async published(): Promise<Postmortem[]> {
    const page = await this.deps.query.list<Postmortem>(POSTMORTEM_ENTITY, {
      index: 'by-status-published',
      partition: ['PUBLISHED'],
      limit: 100,
      sort: 'DESC',
    });
    return page.items.map((i) => i.payload);
  }

  private async timeline(incidentId: string): Promise<Postmortem['timeline']> {
    const page = await this.deps.query.list<AuditRecord>(AUDIT_ENTITY, {
      index: 'by-correlation-at',
      partition: [`incident:${incidentId}`],
      limit: 100,
      sort: 'ASC',
    });
    return page.items
      .map((i) => i.payload)
      .filter((a) => a.outcome === 'SUCCESS')
      .map((a) => ({
        at: a.at,
        action: a.action,
        actor: a.actor.accountId ?? a.actor.type,
        outcome: a.outcome,
      }));
  }

  private async mitigations(incidentId: string) {
    const page = await this.deps.query.list<MitigationProposal>(MITIGATION_ENTITY, {
      index: 'by-incident-updated',
      partition: [incidentId],
      limit: 20,
      sort: 'ASC',
    });
    return page.items.map(({ payload: m }) => ({
      type: m.type,
      status: m.status,
      summary: m.execution?.summary ?? m.description,
    }));
  }

  private async loadIncident(id: string): Promise<Incident> {
    const rec = await this.deps.store.getEntity<Incident>(INCIDENT_ENTITY, id);
    if (!rec) throw new AppError('NOT_FOUND', 'Incident not found.');
    return rec.payload;
  }

  private pmWrite(pm: Postmortem, previousVersion: number | null): EntityWrite {
    return {
      entityName: POSTMORTEM_ENTITY,
      key: pm.incidentId,
      record: pmRecord(pm),
      expectedVersion: previousVersion,
    };
  }
}
