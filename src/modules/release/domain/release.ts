/**
 * Release aggregate behaviour (docs/architecture/domain-model.md invariants R1–R5).
 * Pure functions return a new Release or throw AppError. Persistence and version bumps happen in the application layer.
 */
import { createHash } from 'node:crypto';
import type { Role } from '../../../platform/authorization/roles';
import { resolveTransition } from '../../../platform/workflow/engine';
import { releaseMachine, type ReleaseCommand } from '../../../platform/workflow/machines';
import { AppError } from '../../../shared/result';
import type { RiskAssessment } from '../../risk/domain/risk-engine';
import type { Release, ReleaseEvidence } from './types';

export const MAX_EVIDENCE = 50;

/**
 * Who may submit each evidence kind. Attestations that relax a gate are restricted
 * (release-guard.md G2: risk acceptance comes from the engineering manager).
 */
export const EVIDENCE_SUBMITTER_ROLES: Record<ReleaseEvidence['kind'], readonly Role[]> = {
  QA_RESULT: ['QA', 'DEVOPS', 'DEVELOPER'],
  LOAD_TEST: ['QA', 'DEVOPS', 'DEVELOPER'],
  ROLLBACK_PLAN: ['DEVELOPER', 'DEVOPS', 'RELEASE_MANAGER'],
  RISK_ACCEPTANCE: ['ENG_MANAGER'],
  PREVENTION_DONE: ['ENG_MANAGER', 'RELEASE_MANAGER'],
  MANUAL_NOTE: ['DEVELOPER', 'QA', 'DEVOPS', 'RELEASE_MANAGER', 'ENG_MANAGER'],
};

/** Throws FORBIDDEN when the submitter may not provide this kind of evidence. */
export function assertMaySubmitEvidence(
  release: Release,
  kind: ReleaseEvidence['kind'],
  submitter: { accountId: string; roles: readonly Role[] },
): void {
  const allowed = EVIDENCE_SUBMITTER_ROLES[kind];
  if (!allowed.some((r) => submitter.roles.includes(r))) {
    throw new AppError('FORBIDDEN', 'Not permitted.', [
      `${kind} evidence requires one of: ${allowed.join(', ')}.`,
    ]);
  }
  if (
    (kind === 'RISK_ACCEPTANCE' || kind === 'PREVENTION_DONE') &&
    submitter.accountId === release.createdBy
  ) {
    throw new AppError('FORBIDDEN', 'Not permitted.', [
      'Separation of duties: the release creator cannot attest risk acceptance or prevention completion.',
    ]);
  }
}
const EVIDENCE_STATES = new Set(['DRAFT', 'BLOCKED', 'AWAITING_APPROVAL', 'APPROVED']);

export type NewRelease = Pick<
  Release,
  'name' | 'description' | 'serviceIds' | 'jiraIssues' | 'tags' | 'changeProfile' | 'plannedStart'
>;

function transition(release: Release, command: ReleaseCommand): Release {
  const t = resolveTransition(releaseMachine, release.status, command);
  if (!t.ok) throw new AppError(t.error.code, t.error.message, t.error.reasons);
  return { ...release, status: t.data.to };
}

/** Hash of every input the risk assessment depends on. */
export function inputHash(
  r: Pick<Release, 'serviceIds' | 'tags' | 'changeProfile' | 'plannedStart' | 'evidence'>,
): string {
  const canonical = JSON.stringify({
    s: [...r.serviceIds].sort(),
    t: [...r.tags].sort(),
    c: r.changeProfile,
    p: r.plannedStart,
    e: r.evidence.map((e) => `${e.id}|${e.kind}|${e.outcome}|${e.suiteId ?? ''}|${e.submittedAt}`).sort(),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

export function createRelease(input: NewRelease, meta: { id: string; actorId: string; now: Date }): Release {
  if (input.serviceIds.length === 0)
    throw new AppError('VALIDATION_ERROR', 'A release must change at least one service.');
  const at = meta.now.toISOString();
  return {
    id: meta.id,
    name: input.name,
    description: input.description,
    serviceIds: [...new Set(input.serviceIds)],
    jiraIssues: input.jiraIssues,
    tags: [...new Set(input.tags)],
    changeProfile: input.changeProfile,
    plannedStart: input.plannedStart,
    evidence: [],
    status: 'DRAFT',
    assessment: null,
    assessmentHash: null,
    approvals: [],
    rejection: null,
    cancellation: null,
    createdBy: meta.actorId,
    createdAt: at,
    updatedAt: at,
    version: 0,
  };
}

export function submitForAssessment(release: Release): Release {
  return transition(release, 'submitForAssessment');
}

/** Moves ASSESSING to BLOCKED or AWAITING_APPROVAL and stores the assessment with the input hash it was based on. */
export function applyAssessment(release: Release, assessment: RiskAssessment): Release {
  const next = transition(
    release,
    assessment.decision === 'BLOCKED' ? 'assessmentBlocked' : 'assessmentPassed',
  );
  return { ...next, assessment, assessmentHash: inputHash(release), updatedAt: assessment.computedAt };
}

/**
 * Adds evidence. When the release has already been assessed, this invalidates the assessment and every approval (R4),
 * and returns `reassess: true` so the caller recomputes the assessment in the same unit of work.
 */
export function addEvidence(
  release: Release,
  evidence: ReleaseEvidence,
): { release: Release; reassess: boolean } {
  if (!EVIDENCE_STATES.has(release.status)) {
    throw new AppError('INVALID_TRANSITION', `A ${release.status} release cannot accept evidence.`);
  }
  if (release.evidence.length >= MAX_EVIDENCE) {
    throw new AppError('VALIDATION_ERROR', `A release can hold at most ${MAX_EVIDENCE} evidence items.`);
  }
  if (release.evidence.some((e) => e.id === evidence.id)) {
    throw new AppError('CONFLICT', `Evidence ${evidence.id} was already recorded.`);
  }
  const withEvidence: Release = {
    ...release,
    evidence: [...release.evidence, evidence],
    updatedAt: evidence.submittedAt,
  };
  if (release.status === 'DRAFT') return { release: withEvidence, reassess: false };
  return { release: { ...transition(withEvidence, 'evidenceUpdated'), approvals: [] }, reassess: true };
}

export function remainingApprovalRoles(release: Release, requiredRoles: readonly Role[]): Role[] {
  const satisfied = new Set(release.approvals.flatMap((a) => a.satisfiedRoles));
  return requiredRoles.filter((r) => !satisfied.has(r));
}

export interface ApproverContext {
  accountId: string;
  roles: readonly Role[];
  requiredRoles: readonly Role[];
  now: Date;
  policyVersion: number;
}

/** Records one approval. Each approval satisfies exactly one remaining required role, so N roles need N people. */
export function approve(release: Release, a: ApproverContext): Release {
  if (release.status !== 'AWAITING_APPROVAL') {
    // Uses the state machine so the error message lists the allowed commands.
    transition(release, 'approve');
  }
  if (!release.assessment || release.assessmentHash !== inputHash(release)) {
    throw new AppError(
      'PRECONDITION_FAILED',
      'The risk assessment is out of date. Re-assess before approving.',
    );
  }
  if (release.assessment.decision !== 'ELIGIBLE') {
    throw new AppError(
      'POLICY_DENIED',
      'Blocked releases cannot be approved.',
      release.assessment.blockingReasons,
    );
  }
  if (a.accountId === release.createdBy) {
    throw new AppError('FORBIDDEN', 'Not permitted.', [
      'Separation of duties: you cannot approve your own request.',
    ]);
  }
  if (release.approvals.some((x) => x.accountId === a.accountId)) {
    throw new AppError('PRECONDITION_FAILED', 'You have already approved this release.');
  }
  const remaining = remainingApprovalRoles(release, a.requiredRoles);
  const role = remaining.find((r) => a.roles.includes(r));
  if (!role) {
    throw new AppError('FORBIDDEN', 'Not permitted.', [
      `Your roles do not satisfy a remaining required approval: ${remaining.join(', ')}.`,
    ]);
  }
  const approvals = [
    ...release.approvals,
    {
      accountId: a.accountId,
      satisfiedRoles: [role],
      at: a.now.toISOString(),
      evidenceHash: release.assessmentHash,
      policyVersion: a.policyVersion,
    },
  ];
  const next: Release = { ...release, approvals, updatedAt: a.now.toISOString() };
  return remaining.length === 1 ? transition(next, 'approve') : next;
}

export function reject(release: Release, actorId: string, reason: string, now: Date): Release {
  if (reason.trim().length < 10)
    throw new AppError('VALIDATION_ERROR', 'A rejection reason of at least 10 characters is required.');
  const next = transition(release, 'reject');
  return {
    ...next,
    rejection: { by: actorId, at: now.toISOString(), reason: reason.trim() },
    updatedAt: now.toISOString(),
  };
}

export function cancel(release: Release, actorId: string, reason: string, now: Date): Release {
  if (reason.trim().length < 5) throw new AppError('VALIDATION_ERROR', 'A cancellation reason is required.');
  const next = transition(release, 'cancel');
  return {
    ...next,
    cancellation: { by: actorId, at: now.toISOString(), reason: reason.trim() },
    updatedAt: now.toISOString(),
  };
}

/**
 * Applies a deployment phase to a release (docs/workflows/release.md).
 * Returns null when the phase does not change the release state. An unapproved deployment does NOT move the release
 * (the deployment record keeps `unapproved = true` as a governance signal instead).
 */
export function applyDeploymentPhase(
  release: Release,
  phase: 'STARTED' | 'COMPLETED' | 'FAILED' | 'ROLLED_BACK',
  now: Date,
): Release | null {
  const command: Record<typeof phase, ReleaseCommand> = {
    STARTED: 'deploymentStarted',
    COMPLETED: 'deploymentCompleted',
    FAILED: 'deploymentFailed',
    ROLLED_BACK: 'rollbackRecorded',
  };
  const t = resolveTransition(releaseMachine, release.status, command[phase]);
  if (!t.ok) return null;
  return { ...release, status: t.data.to, updatedAt: now.toISOString() };
}
