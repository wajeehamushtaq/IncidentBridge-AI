/** Incident aggregate behaviour (invariants I1–I5). Pure: returns a new Incident or throws AppError. */
import type { Severity } from '../../../platform/configuration/schema';
import { resolveTransition } from '../../../platform/workflow/engine';
import { incidentMachine, type IncidentCommand } from '../../../platform/workflow/machines';
import { AppError } from '../../../shared/result';
import type { CorrelationResult } from './correlation';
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
