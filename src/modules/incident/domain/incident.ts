/** Incident aggregate behaviour (invariants I1–I5). Pure: returns a new Incident or throws AppError. */
import type { Severity } from '../../../platform/configuration/schema';
import { resolveTransition } from '../../../platform/workflow/engine';
import { incidentMachine, type IncidentCommand } from '../../../platform/workflow/machines';
import { AppError } from '../../../shared/result';
import type { CorrelationResult } from './correlation';
import {
  confirm,
  recordCheck,
  startVerification,
  type RecoveryVerification,
  type RequirementType,
} from '../../recovery/domain/recovery';
import type { AlertRecord, Incident, IncidentEvidence } from './types';

export const MAX_ALERTS = 50;
export const MAX_EVIDENCE = 100;

function transition(incident: Incident, command: IncidentCommand): Incident {
  const t = resolveTransition(incidentMachine, incident.status, command);
  if (!t.ok) throw new AppError(t.error.code, t.error.message, t.error.reasons);
  return { ...incident, status: t.data.to };
}

const assertOpen = (incident: Incident) => {
  if (incident.status === 'CLOSED')
    throw new AppError('INVALID_TRANSITION', 'The incident is closed. Reopen it first.');
};

export type NewIncident = Pick<
  Incident,
  | 'title'
  | 'description'
  | 'severity'
  | 'serviceIds'
  | 'affectedServiceIds'
  | 'source'
  | 'dedupKey'
  | 'detectedAt'
  | 'businessImpact'
>;

export function createIncident(
  input: NewIncident,
  meta: { id: string; actorId: string; now: Date },
): Incident {
  if (input.serviceIds.length === 0)
    throw new AppError('VALIDATION_ERROR', 'An incident must name at least one service.');
  const at = meta.now.toISOString();
  return {
    ...input,
    id: meta.id,
    status: 'DETECTED',
    alertCount: 0,
    alerts: [],
    evidence: [],
    suspectedCauses: [],
    classification: 'INSUFFICIENT_EVIDENCE',
    classificationReasons: ['No evidence analysed yet.'],
    commanderId: null,
    createdBy: meta.actorId,
    createdAt: at,
    updatedAt: at,
    closedAt: null,
    reopenCount: 0,
    recovery: null,
    verificationRounds: 0,
    version: 0,
  };
}

export function mergeAlert(incident: Incident, alert: AlertRecord, now: Date): Incident {
  assertOpen(incident);
  return {
    ...incident,
    alertCount: incident.alertCount + 1,
    alerts: [...incident.alerts, alert].slice(-MAX_ALERTS),
    updatedAt: now.toISOString(),
  };
}

export function addEvidence(incident: Incident, evidence: IncidentEvidence, now: Date): Incident {
  assertOpen(incident);
  if (incident.evidence.some((e) => e.id === evidence.id)) {
    throw new AppError('CONFLICT', `Evidence ${evidence.id} was already recorded.`);
  }
  if (incident.evidence.length >= MAX_EVIDENCE) {
    throw new AppError('VALIDATION_ERROR', `An incident can hold at most ${MAX_EVIDENCE} evidence items.`);
  }
  return { ...incident, evidence: [...incident.evidence, evidence], updatedAt: now.toISOString() };
}

export function applyCorrelation(incident: Incident, result: CorrelationResult): Incident {
  return {
    ...incident,
    suspectedCauses: result.suspectedCauses,
    classification: result.classification,
    classificationReasons: result.reasons,
  };
}

export function triage(
  incident: Incident,
  t: { severity: Severity; commanderId: string; now: Date },
): Incident {
  const next = transition(incident, 'triage');
  return { ...next, severity: t.severity, commanderId: t.commanderId, updatedAt: t.now.toISOString() };
}

export function startInvestigation(incident: Incident, now: Date): Incident {
  return { ...transition(incident, 'startInvestigation'), updatedAt: now.toISOString() };
}

export function dismiss(incident: Incident, actorId: string, reason: string, now: Date): Incident {
  if (reason.trim().length < 10)
    throw new AppError('VALIDATION_ERROR', 'A dismissal reason of at least 10 characters is required.');
  const next = transition(incident, 'dismissAsFalsePositive');
  return {
    ...next,
    closedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    classificationReasons: [
      ...next.classificationReasons,
      `Dismissed as false positive by ${actorId}: ${reason.trim()}`,
    ],
  };
}

export function decideCause(
  incident: Incident,
  causeId: string,
  decision: 'CONFIRMED' | 'REJECTED',
  actorId: string,
  note: string,
  now: Date,
): Incident {
  assertOpen(incident);
  const cause = incident.suspectedCauses.find((c) => c.id === causeId);
  if (!cause) throw new AppError('NOT_FOUND', 'Suspected cause not found.');
  if (cause.status !== 'HYPOTHESIS')
    throw new AppError('PRECONDITION_FAILED', `This cause was already ${cause.status}.`);
  if (note.trim().length < 5)
    throw new AppError('VALIDATION_ERROR', 'A note explaining the decision is required.');
  return {
    ...incident,
    suspectedCauses: incident.suspectedCauses.map((c) =>
      c.id === causeId ? { ...c, status: decision, decidedBy: actorId, decisionNote: note.trim() } : c,
    ),
    updatedAt: now.toISOString(),
  };
}

// ---------------- RecoveryGuard lifecycle (docs/workflows/recovery.md) ----------------

export interface VerificationInput {
  requirements: readonly RequirementType[];
  verifiedMitigation: { id: string; completedAt: string } | null;
  noMitigationReason: string | null;
  now: Date;
}

/** Starts a new verification round. Callers use it right after the incident moves to VERIFYING. */
export function enterVerification(incident: Incident, input: VerificationInput): Incident {
  if (incident.status !== 'VERIFYING') {
    throw new AppError(
      'INVALID_TRANSITION',
      `Verification starts in VERIFYING (incident is ${incident.status}).`,
    );
  }
  const round = (incident.verificationRounds ?? 0) + 1; // incidents stored before Phase 5 lack the field
  return {
    ...incident,
    verificationRounds: round,
    recovery: startVerification({ round, serviceIds: incident.serviceIds, ...input }),
    updatedAt: input.now.toISOString(),
  };
}

/** INVESTIGATING -> VERIFYING without a mitigation (e.g. self-healed infrastructure). A reason is required. */
export function skipMitigation(
  incident: Incident,
  reason: string,
  requirements: readonly RequirementType[],
  now: Date,
): Incident {
  if (reason.trim().length < 10) {
    throw new AppError('VALIDATION_ERROR', 'Explain why no mitigation is needed (at least 10 characters).');
  }
  const next = transition(incident, 'noMitigationNeeded');
  return enterVerification(next, {
    requirements,
    verifiedMitigation: null,
    noMitigationReason: reason.trim(),
    now,
  });
}

export function submitRecoveryCheck(
  incident: Incident,
  checkId: string,
  outcome: 'PASSED' | 'FAILED',
  e: { by: string; evidenceRef: string; observedAt: Date; note: string },
  now: Date,
): Incident {
  if (incident.status !== 'VERIFYING' || !incident.recovery) {
    throw new AppError(
      'INVALID_TRANSITION',
      `Recovery evidence is accepted while VERIFYING (incident is ${incident.status}).`,
    );
  }
  const recovery = recordCheck(incident.recovery, checkId, outcome, e);
  const next: Incident = { ...incident, recovery, updatedAt: now.toISOString() };
  // V3: a failed check reopens the investigation.
  return recovery.status === 'FAILED' ? transition(next, 'verificationFailed') : next;
}

/** I3 + V2: only callers that verified the IC role reach here. Readiness is re-checked server-side. */
export function confirmRestoration(incident: Incident, by: string, now: Date): Incident {
  if (incident.status !== 'VERIFYING' || !incident.recovery) transition(incident, 'confirmRestoration');
  const recovery = confirm(incident.recovery as RecoveryVerification, by, now);
  return { ...transition(incident, 'confirmRestoration'), recovery, updatedAt: now.toISOString() };
}

/** I4: the caller checks the postmortem requirement for the severity. */
export function close(incident: Incident, now: Date): Incident {
  const next = transition(incident, 'close');
  return { ...next, closedAt: now.toISOString(), updatedAt: now.toISOString() };
}

/** I5: reopen keeps history, invalidates the recovery verification, and goes back to INVESTIGATING. */
export function reopen(incident: Incident, by: string, reason: string, now: Date): Incident {
  if (reason.trim().length < 10)
    throw new AppError('VALIDATION_ERROR', 'A reopen reason of at least 10 characters is required.');
  const next = transition(incident, 'reopen');
  return {
    ...next,
    recovery: null,
    closedAt: null,
    reopenCount: (incident.reopenCount ?? 0) + 1,
    classificationReasons: [...next.classificationReasons, `Reopened by ${by}: ${reason.trim()}`],
    updatedAt: now.toISOString(),
  };
}
