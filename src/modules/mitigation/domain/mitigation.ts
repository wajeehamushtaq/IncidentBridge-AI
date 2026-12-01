/**
 * Mitigation Management domain (docs/workflows/mitigation.md, invariants M1–M4).
 * IncidentBridge never executes infrastructure changes. Humans execute, and the app records the evidence.
 */
import { createHash } from 'node:crypto';
import type { Role } from '../../../platform/authorization/roles';
import type { Severity } from '../../../platform/configuration/schema';
import { resolveTransition } from '../../../platform/workflow/engine';
import {
  mitigationMachine,
  type MitigationCommand,
  type MitigationState,
} from '../../../platform/workflow/machines';
import { AppError } from '../../../shared/result';
import type { Incident } from '../../incident/domain/types';

export const MITIGATION_TYPES = ['ROLLBACK', 'FORWARD_FIX', 'FEATURE_DISABLE', 'OPERATIONAL'] as const;
export type MitigationType = (typeof MITIGATION_TYPES)[number];
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface MitigationProposal {
  id: string;
  incidentId: string;
  type: MitigationType;
  description: string;
  riskNote: string;
  risk: { level: RiskLevel; warnings: string[] };
  evidenceRefs: string[];
  /** Incident evidence and cause state the approvals are based on (M2). */
  evidenceHash: string;
  requiredRoles: Role[];
  approvals: { accountId: string; role: Role; at: string; evidenceHash: string }[];
  status: MitigationState;
  proposedBy: string;
  proposedAt: string;
  expiresAt: string;
  invalidations: number;
  rejection: { by: string; at: string; reason: string } | null;
  cancellation: { by: string; at: string; reason: string } | null;
  execution: {
    by: string;
    startedAt: string;
    completedAt?: string;
    outcome?: 'SUCCESS' | 'FAILURE';
    summary?: string;
  } | null;
  executionTaskId: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

const ACTIVE: ReadonlySet<MitigationState> = new Set(['AWAITING_APPROVAL', 'APPROVED']);

function transition(p: MitigationProposal, command: MitigationCommand): MitigationProposal {
  const t = resolveTransition(mitigationMachine, p.status, command);
  if (!t.ok) throw new AppError(t.error.code, t.error.message, t.error.reasons);
  return { ...p, status: t.data.to };
}

/** Hash of the facts approvals rely on: evidence ids plus cause decisions (order-independent). */
export function incidentStateHash(incident: Pick<Incident, 'evidence' | 'suspectedCauses'>): string {
  const canonical = JSON.stringify({
    e: incident.evidence.map((e) => e.id).sort(),
    c: incident.suspectedCauses.map((c) => `${c.id}:${c.status}`).sort(),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function assessMitigationRisk(
  type: MitigationType,
  ctx: { migrationIrreversible: boolean | null; severity: Severity },
): { level: RiskLevel; warnings: string[] } {
  const base: Record<MitigationType, RiskLevel> = {
    FEATURE_DISABLE: 'LOW',
    ROLLBACK: 'MEDIUM',
    OPERATIONAL: 'MEDIUM',
    FORWARD_FIX: ctx.severity === 'P1' ? 'HIGH' : 'MEDIUM',
  };
  if (type === 'ROLLBACK' && ctx.migrationIrreversible === true) {
    return {
      level: 'HIGH',
      warnings: [
        'The release being rolled back contains a database migration that is not confirmed reversible.',
      ],
    };
  }
  const warnings =
    type === 'ROLLBACK' && ctx.migrationIrreversible === null
      ? ['Database migration reversibility of the deployed release is unknown; verify before rolling back.']
      : [];
  return { level: base[type], warnings };
}

export interface ProposalInput {
  incidentId: string;
  type: MitigationType;
  description: string;
  riskNote: string;
  evidenceRefs: string[];
  requiredRoles: Role[];
  risk: { level: RiskLevel; warnings: string[] };
  evidenceHash: string;
  ttlMinutes: number;
}

export function propose(
  input: ProposalInput,
  meta: { id: string; actorId: string; now: Date },
): MitigationProposal {
  if (input.requiredRoles.length === 0) {
    throw new AppError(
      'PRECONDITION_FAILED',
      'The mitigation policy defines no approver roles for this severity.',
    );
  }
  const at = meta.now.toISOString();
  const proposed: MitigationProposal = {
    id: meta.id,
    incidentId: input.incidentId,
    type: input.type,
    description: input.description,
    riskNote: input.riskNote,
    risk: input.risk,
    evidenceRefs: input.evidenceRefs,
    evidenceHash: input.evidenceHash,
    requiredRoles: [...new Set(input.requiredRoles)],
    approvals: [],
    status: 'PROPOSED',
    proposedBy: meta.actorId,
    proposedAt: at,
    expiresAt: new Date(meta.now.getTime() + input.ttlMinutes * 60_000).toISOString(),
    invalidations: 0,
    rejection: null,
    cancellation: null,
    execution: null,
    executionTaskId: null,
    createdAt: at,
    updatedAt: at,
    version: 0,
  };
  return transition(proposed, 'submit');
}

export function remainingRoles(p: MitigationProposal): Role[] {
  const satisfied = new Set(p.approvals.map((a) => a.role));
  return p.requiredRoles.filter((r) => !satisfied.has(r));
}

/**
 * Applies expiry and evidence invalidation lazily. Callers persist the result when `changed` is set.
 * - now >= expiresAt while awaiting or approved: EXPIRED.
 * - incident state changed: approvals cleared, and an APPROVED proposal goes back to AWAITING_APPROVAL.
 */
export function refreshValidity(
  p: MitigationProposal,
  currentHash: string,
  now: Date,
): { proposal: MitigationProposal; changed: 'expired' | 'invalidated' | null } {
  if (!ACTIVE.has(p.status)) return { proposal: p, changed: null };
  const at = now.toISOString();
  if (now.getTime() >= Date.parse(p.expiresAt)) {
    return { proposal: { ...transition(p, 'expire'), updatedAt: at }, changed: 'expired' };
  }
  if (currentHash !== p.evidenceHash) {
    const base = p.status === 'APPROVED' ? transition(p, 'evidenceChanged') : p;
    return {
      proposal: {
        ...base,
        approvals: [],
        evidenceHash: currentHash,
        invalidations: p.invalidations + 1,
        updatedAt: at,
      },
      changed: 'invalidated',
    };
  }
  return { proposal: p, changed: null };
}

export function approve(
  p: MitigationProposal,
  a: { accountId: string; roles: readonly Role[]; now: Date; currentHash: string },
): MitigationProposal {
  if (p.status !== 'AWAITING_APPROVAL') transition(p, 'approve');
  if (now(a) >= Date.parse(p.expiresAt))
    throw new AppError('PRECONDITION_FAILED', 'This proposal has expired.');
  if (a.currentHash !== p.evidenceHash) {
    throw new AppError(
      'PRECONDITION_FAILED',
      'The incident evidence changed since this proposal was reviewed. Reload.',
    );
  }
  if (a.accountId === p.proposedBy) {
    throw new AppError('FORBIDDEN', 'Not permitted.', [
      'Separation of duties: you cannot approve your own request.',
    ]);
  }
  if (p.approvals.some((x) => x.accountId === a.accountId)) {
    throw new AppError('PRECONDITION_FAILED', 'You have already approved this proposal.');
  }
  const remaining = remainingRoles(p);
  const role = remaining.find((r) => a.roles.includes(r));
  if (!role) {
    throw new AppError('FORBIDDEN', 'Not permitted.', [
      `Your roles do not satisfy a remaining required approval: ${remaining.join(', ')}.`,
    ]);
  }
  const next: MitigationProposal = {
    ...p,
    approvals: [
      ...p.approvals,
      { accountId: a.accountId, role, at: a.now.toISOString(), evidenceHash: p.evidenceHash },
    ],
    updatedAt: a.now.toISOString(),
  };
  return remaining.length === 1 ? transition(next, 'approve') : next;
}

const now = (a: { now: Date }) => a.now.getTime();

export function reject(p: MitigationProposal, actorId: string, reason: string, at: Date): MitigationProposal {
  if (reason.trim().length < 10)
    throw new AppError('VALIDATION_ERROR', 'A rejection reason of at least 10 characters is required.');
  return {
    ...transition(p, 'reject'),
    rejection: { by: actorId, at: at.toISOString(), reason: reason.trim() },
    updatedAt: at.toISOString(),
  };
}

export function cancel(p: MitigationProposal, actorId: string, reason: string, at: Date): MitigationProposal {
  if (reason.trim().length < 5) throw new AppError('VALIDATION_ERROR', 'A cancellation reason is required.');
  return {
    ...transition(p, 'cancel'),
    cancellation: { by: actorId, at: at.toISOString(), reason: reason.trim() },
    updatedAt: at.toISOString(),
  };
}

export function startExecution(
  p: MitigationProposal,
  actorId: string,
  currentHash: string,
  at: Date,
): MitigationProposal {
  if (p.status !== 'APPROVED') transition(p, 'startExecution');
  if (at.getTime() >= Date.parse(p.expiresAt))
    throw new AppError('PRECONDITION_FAILED', 'The approval has expired.');
  if (currentHash !== p.evidenceHash) {
    throw new AppError(
      'PRECONDITION_FAILED',
      'The incident evidence changed after approval; re-approval is required.',
    );
  }
  return {
    ...transition(p, 'startExecution'),
    execution: { by: actorId, startedAt: at.toISOString() },
    updatedAt: at.toISOString(),
  };
}

export function recordExecution(
  p: MitigationProposal,
  actorId: string,
  outcome: 'SUCCESS' | 'FAILURE',
  summary: string,
  at: Date,
): MitigationProposal {
  if (summary.trim().length === 0)
    throw new AppError('VALIDATION_ERROR', 'An execution summary is required.');
  const next = transition(p, outcome === 'SUCCESS' ? 'recordSuccess' : 'recordFailure');
  return {
    ...next,
    execution: {
      by: p.execution?.by ?? actorId,
      startedAt: p.execution?.startedAt ?? at.toISOString(),
      completedAt: at.toISOString(),
      outcome,
      summary: summary.trim(),
    },
    updatedAt: at.toISOString(),
  };
}
