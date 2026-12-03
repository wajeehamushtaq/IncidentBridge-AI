/**
 * ReleaseGuard application service (docs/specifications/release-guard.md).
 * Every command: authorize -> load (strongly consistent) -> version check -> domain rule -> commit through CommandRunner.
 */
import type { EvidenceInput, ReleaseCreateInput } from '../../../contracts/release';
import type { CommandRunner } from '../../../platform/application/command-runner';
import { AUDIT_ENTITY, type AuditRecord } from '../../../platform/audit/audit-record';
import {
  assertAuthorized,
  assertMayAttempt,
  authorize,
  type Action,
} from '../../../platform/authorization/authorize';
import { SIMULATOR_ACTOR, type ActorContext, type Role } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type { AnyNewEvent } from '../../../platform/events/registry';
import { resolveTransition } from '../../../platform/workflow/engine';
import { releaseMachine, type ReleaseState } from '../../../platform/workflow/machines';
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
import { assessRisk, type HistoryContext } from '../../risk/domain/risk-engine';
import * as domain from '../domain/release';
import type { Release, ReleaseEvidence } from '../domain/types';
import type { JiraIssueLookup, ReliabilityHistory } from './ports';

export const RELEASE_ENTITY = 'releases';

export interface ReleaseServiceDeps {
  runner: CommandRunner;
  store: TransactionalStore;
  query: EntityQuery;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  jira: JiraIssueLookup;
  history: ReliabilityHistory;
  clock: Clock;
  ids: IdGenerator;
}

export type ReleaseAction = 'addEvidence' | 'submitForAssessment' | 'approve' | 'reject' | 'cancel';

export interface ReleaseView {
  release: Release;
  requiredApprovalRoles: Role[];
  remainingApprovalRoles: Role[];
  allowedActions: ReleaseAction[];
  serviceNames: Record<string, string>;
  assessmentStale: boolean;
}

export interface ReleaseSummary {
  id: string;
  name: string;
  status: ReleaseState;
  serviceIds: string[];
  band: string | null;
  score: number | null;
  decision: string | null;
  updatedAt: string;
  version: number;
}

export const toReleaseRecord = (r: Release): EntityRecord<Release> => ({
  version: r.version,
  updatedAt: r.updatedAt,
  payload: r,
  status: r.status,
  band: r.assessment?.band ?? 'NONE',
  primaryServiceId: r.serviceIds[0] ?? '',
});

const summarize = (r: Release): ReleaseSummary => ({
  id: r.id,
  name: r.name,
  status: r.status,
  serviceIds: r.serviceIds,
  band: r.assessment?.band ?? null,
  score: r.assessment?.score ?? null,
  decision: r.assessment?.decision ?? null,
  updatedAt: r.updatedAt,
  version: r.version,
});

const ref = (r: Release) => ({ releaseId: r.id, name: r.name });

export class ReleaseService {
  constructor(private readonly deps: ReleaseServiceDeps) {}

  // ---------- queries ----------

  async formOptions(actor: ActorContext) {
    assertAuthorized(actor, 'release.list');
    const active = await this.deps.config.getActive();
    return {
      configured: active !== undefined,
      services: (active?.config.services ?? []).map((s) => ({ id: s.id, name: s.name, tier: s.tier })),
      tags: active?.config.tags ?? [],
      canCreate: authorize(actor, 'release.create').allowed,
    };
  }

  async list(actor: ActorContext, opts: { status?: ReleaseState; cursor?: string; limit: number }) {
    assertAuthorized(actor, 'release.list');
    const page = await this.deps.query.list<Release>(RELEASE_ENTITY, {
      index: opts.status ? 'by-status-updated' : 'by-updated',
      ...(opts.status ? { partition: [opts.status] } : {}),
      limit: opts.limit,
      sort: 'DESC',
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
    });
    return { items: page.items.map((i) => summarize(i.payload)), cursor: page.cursor ?? null };
  }

  async get(actor: ActorContext, releaseId: string): Promise<ReleaseView> {
    assertAuthorized(actor, 'release.get');
    const [release, active] = await Promise.all([this.load(releaseId), this.deps.config.getActive()]);
    return this.view(actor, release, active);
  }

  /** Audit timeline for a release (newest first). Built from the append-only audit log. */
  async timeline(actor: ActorContext, releaseId: string) {
    assertAuthorized(actor, 'release.get');
    assertAuthorized(actor, 'audit.listForTarget');
    await this.load(releaseId);
    const page = await this.deps.query.list<AuditRecord>(AUDIT_ENTITY, {
      index: 'by-correlation-at',
      partition: [`release:${releaseId}`],
      limit: 50,
      sort: 'DESC',
    });
    return page.items.map((i) => i.payload);
  }

  // ---------- commands ----------

  async create(actor: ActorContext, input: ReleaseCreateInput): Promise<ReleaseView> {
    const id = this.deps.ids.next();
    return this.deps.runner.execute(
      {
        actor,
        action: 'release.create',
        targetType: 'Release',
        targetId: id,
        correlationId: `release:${id}`,
      },
      async () => {
        assertAuthorized(actor, 'release.create');
        const active = await this.requireConfig();
        const known = new Set(active.config.services.map((s) => s.id));
        const unknownServices = input.serviceIds.filter((s) => !known.has(s));
        if (unknownServices.length > 0) {
          throw new AppError('VALIDATION_ERROR', `Unknown services: ${unknownServices.join(', ')}.`);
        }
        const unknownTags = input.tags.filter((t) => !active.config.tags.includes(t));
        if (unknownTags.length > 0)
          throw new AppError('VALIDATION_ERROR', `Unknown tags: ${unknownTags.join(', ')}.`);

        const keys = [...new Set(input.jiraIssueKeys)];
        const { found, missing } =
          keys.length > 0 ? await this.deps.jira.lookup(keys) : { found: [], missing: [] };
        if (missing.length > 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            `Jira issues not found or not visible to you: ${missing.join(', ')}.`,
          );
        }

        const release = domain.createRelease(
          {
            name: sanitizeText(input.name, 120),
            description: sanitizeText(input.description, 2000),
            serviceIds: input.serviceIds,
            jiraIssues: found.map((i) => ({ ...i, summary: sanitizeText(i.summary, 255) })),
            tags: input.tags,
            changeProfile: input.changeProfile,
            plannedStart: input.plannedStart,
          },
          { id, actorId: actor.accountId, now: this.deps.clock.now() },
        );
        const saved = { ...release, version: 1 };
        return {
          result: this.view(actor, saved, active),
          writes: [this.write(saved, null)],
          // `release` is still version 0, so the event carries aggregateVersion 1 (the saved version).
          events: [
            this.event('ReleaseCandidateCreated@1', release, { ...ref(saved), serviceIds: saved.serviceIds }),
          ],
          policyVersion: active.version,
        };
      },
    );
  }

  async addEvidence(actor: ActorContext, releaseId: string, expectedVersion: number, input: EvidenceInput) {
    return this.command(actor, 'release.addEvidence', releaseId, expectedVersion, async (release, active) => {
      domain.assertMaySubmitEvidence(release, input.kind, {
        accountId: actor.accountId,
        roles: [...actor.roles],
      });
      const evidence: ReleaseEvidence = {
        id: this.deps.ids.next(),
        kind: input.kind,
        outcome: input.outcome,
        summary: sanitizeText(input.summary, 2000),
        source: 'USER',
        submittedBy: actor.accountId,
        submittedAt: this.deps.clock.now().toISOString(),
        ...(input.suiteId ? { suiteId: input.suiteId } : {}),
        ...(input.url ? { url: input.url } : {}),
      };
      const added = domain.addEvidence(release, evidence);
      const events: Omit<AnyNewEvent, 'correlationId' | 'actor'>[] = [
        this.event('ReleaseEvidenceAdded@1', release, {
          ...ref(release),
          evidenceId: evidence.id,
          kind: evidence.kind,
          outcome: evidence.outcome,
        }),
      ];
      if (!added.reassess) return { release: added.release, events, evidenceRefs: [evidence.id] };
      const assessed = await this.assessAndApply(added.release, active);
      return {
        release: assessed.release,
        events: [...events, ...assessed.events],
        evidenceRefs: [evidence.id],
      };
    });
  }

  async submitForAssessment(actor: ActorContext, releaseId: string, expectedVersion: number) {
    return this.command(
      actor,
      'release.submitForAssessment',
      releaseId,
      expectedVersion,
      async (release, active) => this.assessAndApply(domain.submitForAssessment(release), active),
    );
  }

  async approve(actor: ActorContext, releaseId: string, expectedVersion: number) {
    return this.command(actor, 'release.approve', releaseId, expectedVersion, async (release, active) => {
      const required = this.requiredRoles(release, active);
      const next = domain.approve(release, {
        accountId: actor.accountId,
        roles: [...actor.roles],
        requiredRoles: required,
        now: this.deps.clock.now(),
        policyVersion: active.version,
      });
      const last = next.approvals.at(-1);
      const remaining = domain.remainingApprovalRoles(next, required);
      const events: Omit<AnyNewEvent, 'correlationId' | 'actor'>[] = [
        this.event('ReleaseApprovalRecorded@1', next, {
          ...ref(next),
          approverAccountId: actor.accountId,
          satisfiedRole: last?.satisfiedRoles[0] ?? '',
          remainingRoles: remaining,
        }),
      ];
      if (next.status === 'APPROVED') {
        events.push(
          this.event('ReleaseApproved@1', next, {
            ...ref(next),
            approverAccountIds: next.approvals.map((a) => a.accountId),
          }),
        );
      }
      return { release: next, events };
    });
  }

  async reject(actor: ActorContext, releaseId: string, expectedVersion: number, reason: string) {
    return this.command(actor, 'release.reject', releaseId, expectedVersion, async (release) => {
      const clean = sanitizeText(reason, 1000);
      const next = domain.reject(release, actor.accountId, clean, this.deps.clock.now());
      return {
        release: next,
        events: [this.event('ReleaseRejected@1', next, { ...ref(next), reason: clean })],
      };
    });
  }

  /** Signed CI/QA pipeline result attached as release evidence (source SIMULATOR; authenticated by HMAC, not by role). */
  async ingestQaResult(
    releaseId: string,
    r: {
      suiteId: string;
      kind: 'REGRESSION' | 'LOAD_TEST' | 'SMOKE';
      passed: boolean;
      total: number;
      failed: number;
      url?: string;
    },
  ): Promise<{ status: 'accepted' | 'ignored'; detail: string }> {
    const rec = await this.deps.store.getEntity<Release>(RELEASE_ENTITY, releaseId);
    if (!rec) return { status: 'ignored', detail: 'Unknown release.' };
    if (!['DRAFT', 'BLOCKED', 'AWAITING_APPROVAL', 'APPROVED'].includes(rec.payload.status)) {
      return {
        status: 'ignored',
        detail: `Release is ${rec.payload.status}; evidence is no longer accepted.`,
      };
    }
    const release = rec.payload;
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'simulator',
        action: 'release.addEvidence',
        targetType: 'Release',
        targetId: releaseId,
        correlationId: `release:${releaseId}`,
      },
      async () => {
        const active = await this.requireConfig();
        const evidence: ReleaseEvidence = {
          id: this.deps.ids.next(),
          kind: r.kind === 'LOAD_TEST' ? 'LOAD_TEST' : 'QA_RESULT',
          outcome: r.passed ? 'PASSED' : 'FAILED',
          ...(r.kind === 'LOAD_TEST' ? {} : { suiteId: r.suiteId }),
          summary: `[Pipeline] ${r.kind.toLowerCase()} ${r.suiteId}: ${r.total - r.failed}/${r.total} passed`,
          ...(r.url ? { url: r.url } : {}),
          source: 'SIMULATOR',
          submittedBy: SIMULATOR_ACTOR.accountId,
          submittedAt: this.deps.clock.now().toISOString(),
        };
        const added = domain.addEvidence(release, evidence);
        const events: Omit<AnyNewEvent, 'correlationId' | 'actor'>[] = [
          this.event('ReleaseEvidenceAdded@1', release, {
            ...ref(release),
            evidenceId: evidence.id,
            kind: evidence.kind,
            outcome: evidence.outcome,
          }),
        ];
        const out = added.reassess
          ? await this.assessAndApply(added.release, active)
          : { release: added.release, events: [] };
        const saved: Release = { ...out.release, version: release.version + 1 };
        return {
          result: null,
          writes: [this.write(saved, release.version)],
          events: [...events, ...out.events],
          policyVersion: active.version,
          evidenceRefs: [evidence.id],
        };
      },
    );
    return { status: 'accepted', detail: `Release evidence recorded (${r.passed ? 'passed' : 'failed'}).` };
  }

  async cancel(actor: ActorContext, releaseId: string, expectedVersion: number, reason: string) {
    return this.command(actor, 'release.cancel', releaseId, expectedVersion, async (release) => {
      if (release.createdBy !== actor.accountId && !actor.roles.has('RELEASE_MANAGER')) {
        throw new AppError('FORBIDDEN', 'Not permitted.', [
          'Only the creator or a release manager can cancel a release.',
        ]);
      }
      const clean = sanitizeText(reason, 1000);
      const next = domain.cancel(release, actor.accountId, clean, this.deps.clock.now());
      return {
        release: next,
        events: [this.event('ReleaseCancelled@1', next, { ...ref(next), reason: clean })],
      };
    });
  }

  // ---------- internals ----------

  private async command(
    actor: ActorContext,
    action: Action,
    releaseId: string,
    expectedVersion: number,
    apply: (
      release: Release,
      active: ActiveConfiguration,
    ) => Promise<{
      release: Release;
      events: Omit<AnyNewEvent, 'correlationId' | 'actor'>[];
      evidenceRefs?: string[];
    }>,
  ): Promise<ReleaseView> {
    return this.deps.runner.execute(
      { actor, action, targetType: 'Release', targetId: releaseId, correlationId: `release:${releaseId}` },
      async () => {
        assertMayAttempt(actor, action);
        const release = await this.load(releaseId);
        assertAuthorized(actor, action, { createdBy: release.createdBy });
        if (release.version !== expectedVersion) {
          throw new AppError('CONFLICT', 'This release was changed by someone else. Reload and try again.');
        }
        const active = await this.requireConfig();
        const out = await apply(release, active);
        const saved: Release = { ...out.release, version: release.version + 1 };
        return {
          result: this.view(actor, saved, active),
          writes: [this.write(saved, release.version)],
          events: out.events,
          policyVersion: active.version,
          ...(out.evidenceRefs ? { evidenceRefs: out.evidenceRefs } : {}),
        };
      },
    );
  }

  private async assessAndApply(release: Release, active: ActiveConfiguration) {
    let history: HistoryContext;
    try {
      history = await this.deps.history.forServices(release.serviceIds);
    } catch {
      history = { status: 'UNAVAILABLE' };
    }
    const assessment = assessRisk({
      release,
      config: active.config,
      configVersion: active.version,
      history,
      now: this.deps.clock.now(),
    });
    const next = domain.applyAssessment(release, assessment);
    const events: Omit<AnyNewEvent, 'correlationId' | 'actor'>[] = [
      this.event('ReleaseRiskAssessed@1', next, {
        ...ref(next),
        score: assessment.score,
        band: assessment.band,
        decision: assessment.decision,
        configVersion: active.version,
      }),
      assessment.decision === 'BLOCKED'
        ? this.event('ReleaseBlocked@1', next, { ...ref(next), reasons: assessment.blockingReasons })
        : this.event('ReleaseApprovalRequested@1', next, {
            ...ref(next),
            requiredRoles: this.requiredRoles(next, active),
          }),
    ];
    return { release: next, events };
  }

  private requiredRoles(release: Release, active: ActiveConfiguration): Role[] {
    return [...active.config.approvalPolicy.release[release.assessment?.band ?? 'CRITICAL']];
  }

  private view(actor: ActorContext, release: Release, active: ActiveConfiguration | undefined): ReleaseView {
    const required = active ? this.requiredRoles(release, active) : [];
    const remaining = domain.remainingApprovalRoles(release, required);
    const stale = release.assessment !== null && release.assessmentHash !== domain.inputHash(release);
    const can = (action: Action) => authorize(actor, action, { createdBy: release.createdBy }).allowed;
    const machineAllows = (cmd: 'submitForAssessment' | 'reject' | 'cancel') =>
      resolveTransition(releaseMachine, release.status, cmd).ok;

    const allowed: ReleaseAction[] = [];
    if (
      can('release.addEvidence') &&
      ['DRAFT', 'BLOCKED', 'AWAITING_APPROVAL', 'APPROVED'].includes(release.status)
    ) {
      allowed.push('addEvidence');
    }
    if (can('release.submitForAssessment') && machineAllows('submitForAssessment'))
      allowed.push('submitForAssessment');
    if (
      can('release.approve') &&
      release.status === 'AWAITING_APPROVAL' &&
      !stale &&
      !release.approvals.some((a) => a.accountId === actor.accountId) &&
      remaining.some((r) => actor.roles.has(r))
    ) {
      allowed.push('approve');
    }
    if (can('release.reject') && machineAllows('reject')) allowed.push('reject');
    if (
      can('release.cancel') &&
      machineAllows('cancel') &&
      (release.createdBy === actor.accountId || actor.roles.has('RELEASE_MANAGER'))
    ) {
      allowed.push('cancel');
    }

    const names = Object.fromEntries((active?.config.services ?? []).map((s) => [s.id, s.name]));
    return {
      release,
      requiredApprovalRoles: required,
      remainingApprovalRoles: remaining,
      allowedActions: allowed,
      serviceNames: names,
      assessmentStale: stale,
    };
  }

  private async load(releaseId: string): Promise<Release> {
    const rec = await this.deps.store.getEntity<Release>(RELEASE_ENTITY, releaseId);
    if (!rec) throw new AppError('NOT_FOUND', 'Release not found.');
    return rec.payload;
  }

  private async requireConfig(): Promise<ActiveConfiguration> {
    const active = await this.deps.config.getActive();
    if (!active)
      throw new AppError(
        'PRECONDITION_FAILED',
        'IncidentBridge is not configured yet. Ask an administrator.',
      );
    return active;
  }

  private write(release: Release, previousVersion: number | null): EntityWrite {
    return {
      entityName: RELEASE_ENTITY,
      key: release.id,
      record: toReleaseRecord(release),
      expectedVersion: previousVersion,
    };
  }

  private event<K extends AnyNewEvent['key']>(
    key: K,
    release: Release,
    payload: Extract<AnyNewEvent, { key: K }>['payload'],
  ): Omit<AnyNewEvent, 'correlationId' | 'actor'> {
    return {
      key,
      aggregateType: 'Release',
      aggregateId: release.id,
      aggregateVersion: release.version + 1,
      payload,
    } as Omit<AnyNewEvent, 'correlationId' | 'actor'>;
  }
}
