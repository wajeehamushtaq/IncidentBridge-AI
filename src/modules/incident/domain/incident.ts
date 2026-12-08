/** Incident aggregate behaviour (invariants I1–I5). Pure: returns a new Incident or throws AppError. */
import type { RecoveryPolicy, Severity } from '../../../platform/configuration/schema';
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
import { markRestored, planMonitor, type RecoveryMonitor } from '../../recovery/domain/monitoring';
import type { AlertRecord, Incident, IncidentEvidence, RecoveryOutcome } from './types';

export const MAX_RECOVERY_HISTORY = 20;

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
  const at = t.now.toISOString();
  return {
    ...next,
    severity: t.severity,
    commanderId: t.commanderId,
    acknowledgedAt: incident.acknowledgedAt ?? at,
    updatedAt: at,
  };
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

/** Demo reset: closes a simulated incident without restoration. The caller checks demo mode and the run marker. */
export function archiveSimulated(incident: Incident, actorId: string, now: Date): Incident {
  const next = transition(incident, 'archiveSimulated');
  return {
    ...next,
    closedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    demoArchived: { at: now.toISOString(), by: actorId },
    classificationReasons: [
      ...next.classificationReasons,
      `[Demo reset] Simulated scenario incident archived by ${actorId} (closed without restoration).`,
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
  /** Recovery policies of the active configuration (snapshotted into the round's monitor). */
  policies?: readonly RecoveryPolicy[];
  configVersion?: number;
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
  const startedAt = input.now.toISOString();
  const monitor = planMonitor(input.policies ?? [], incident.serviceIds, {
    configVersion: input.configVersion ?? 0,
    startedAt,
    notBefore: input.verifiedMitigation?.completedAt ?? startedAt,
  });
  return {
    ...incident,
    verificationRounds: round,
    recovery: startVerification({
      round,
      serviceIds: incident.serviceIds,
      requirements: input.requirements,
      verifiedMitigation: input.verifiedMitigation,
      noMitigationReason: input.noMitigationReason,
      now: input.now,
      monitor,
    }),
    updatedAt: startedAt,
  };
}

/** INVESTIGATING -> VERIFYING without a mitigation (e.g. self-healed infrastructure). A reason is required. */
export function skipMitigation(
  incident: Incident,
  reason: string,
  requirements: readonly RequirementType[],
  now: Date,
  policies: { policies: readonly RecoveryPolicy[]; configVersion: number } = {
    policies: [],
    configVersion: 0,
  },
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
    ...policies,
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
  if (recovery.status !== 'FAILED') return next;
  return withOutcome(transition(next, 'verificationFailed'), {
    round: recovery.round,
    outcome: 'FAILED',
    monitorStatus: recovery.monitor?.status ?? null,
    at: now.toISOString(),
    reasons: recovery.checks.filter((c) => c.status === 'FAILED').map((c) => `${c.id}: ${c.note}`),
  });
}

const withOutcome = (incident: Incident, o: RecoveryOutcome): Incident => ({
  ...incident,
  recoveryHistory: [...(incident.recoveryHistory ?? []), o].slice(-MAX_RECOVERY_HISTORY),
});

/**
 * Manual MONITORING_HEALTHY submissions: a person may always report FAILED, but PASSED is refused while a recovery
 * policy decides the check from metrics (policy-driven, no manual bypass).
 */
export function assertManualMonitoringAllowed(
  incident: Incident,
  checkId: string,
  outcome: 'PASSED' | 'FAILED',
) {
  const check = incident.recovery?.checks.find((c) => c.id === checkId);
  if (check?.requirement === 'MONITORING_HEALTHY' && outcome === 'PASSED' && incident.recovery?.monitor) {
    throw new AppError(
      'PRECONDITION_FAILED',
      'Monitoring health is decided by the recovery policy from metric samples and cannot be passed manually.',
      incident.recovery.monitor.services.map((s) => `${s.serviceId}: ${s.reasons.join(' ')}`),
    );
  }
}

export interface MonitorApplication {
  incident: Incident;
  /** What the monitor decision did to the incident. */
  effect: 'NONE' | 'CHECK_PASSED' | 'CHECK_FAILED' | 'REOPENED';
}

/**
 * Applies an updated recovery monitor (pure). The caller supplies the evidence item that records the decision.
 * - VERIFYING + RECOVERED: MONITORING_HEALTHY passes (system, deterministic policy).
 * - VERIFYING + REGRESSED / RECOVERY_FAILED: MONITORING_HEALTHY fails -> INVESTIGATING (verification failed).
 * - RESTORED + REGRESSED inside the watch window: the incident is reopened by the system.
 */
export function applyMonitor(
  incident: Incident,
  monitor: RecoveryMonitor,
  decision: { evidenceRef: string; note: string },
  now: Date,
): MonitorApplication {
  if (!incident.recovery) throw new AppError('INVALID_TRANSITION', 'No recovery verification in progress.');
  const updated: Incident = {
    ...incident,
    recovery: { ...incident.recovery, monitor },
    updatedAt: now.toISOString(),
  };
  const check = incident.recovery.checks.find((c) => c.requirement === 'MONITORING_HEALTHY');
  if (incident.status === 'VERIFYING' && check) {
    const target =
      monitor.status === 'RECOVERED'
        ? 'PASSED'
        : monitor.status === 'REGRESSED' || monitor.status === 'RECOVERY_FAILED'
          ? 'FAILED'
          : null;
    if (target && check.status !== target && incident.recovery.status !== 'FAILED') {
      const next = submitRecoveryCheck(
        updated,
        check.id,
        target,
        { by: 'system', evidenceRef: decision.evidenceRef, observedAt: now, note: decision.note },
        now,
      );
      return { incident: next, effect: target === 'PASSED' ? 'CHECK_PASSED' : 'CHECK_FAILED' };
    }
    return { incident: updated, effect: 'NONE' };
  }
  if (incident.status === 'RESTORED' && monitor.status === 'REGRESSED') {
    const reopened = reopen(updated, 'system', `Regression after restoration. ${decision.note}`, now);
    return {
      incident: withOutcome(
        { ...reopened, recovery: { ...incident.recovery, monitor } },
        {
          round: incident.recovery.round,
          outcome: 'REGRESSED_AFTER_RESTORE',
          monitorStatus: monitor.status,
          at: now.toISOString(),
          reasons: [decision.note],
        },
      ),
      effect: 'REOPENED',
    };
  }
  return { incident: updated, effect: 'NONE' };
}

/** I3 + V2: only callers that verified the IC role reach here. Readiness is re-checked server-side. */
export function confirmRestoration(incident: Incident, by: string, now: Date): Incident {
  if (incident.status !== 'VERIFYING' || !incident.recovery) transition(incident, 'confirmRestoration');
  const confirmed = confirm(incident.recovery as RecoveryVerification, by, now);
  const recovery = confirmed.monitor
    ? { ...confirmed, monitor: markRestored(confirmed.monitor, now) }
    : confirmed;
  return withOutcome(
    {
      ...transition(incident, 'confirmRestoration'),
      recovery,
      restoredAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    {
      round: recovery.round,
      outcome: 'CONFIRMED',
      monitorStatus: recovery.monitor?.status ?? null,
      at: now.toISOString(),
      reasons: [`Restoration confirmed by ${by}.`],
    },
  );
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
