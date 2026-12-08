/**
 * State machines. These must match the diagrams in docs/workflows/*.md. Guards live in the module use cases.
 */
import { defineMachine } from './engine';

// ---------- Release (docs/workflows/release.md) ----------
export const RELEASE_STATES = [
  'DRAFT',
  'ASSESSING',
  'BLOCKED',
  'AWAITING_APPROVAL',
  'APPROVED',
  'DEPLOYING',
  'MONITORING',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
  'FAILED',
  'ROLLED_BACK',
] as const;
export type ReleaseState = (typeof RELEASE_STATES)[number];
export type ReleaseCommand =
  | 'submitForAssessment'
  | 'assessmentPassed'
  | 'assessmentBlocked'
  | 'evidenceUpdated'
  | 'approve'
  | 'reject'
  | 'deploymentStarted'
  | 'deploymentCompleted'
  | 'deploymentFailed'
  | 'completeMonitoring'
  | 'rollbackRecorded'
  | 'cancel';

export const releaseMachine = defineMachine<ReleaseState, ReleaseCommand>({
  name: 'Release',
  initial: 'DRAFT',
  states: RELEASE_STATES,
  terminal: ['COMPLETED', 'REJECTED', 'CANCELLED', 'ROLLED_BACK'],
  transitions: [
    { command: 'submitForAssessment', from: ['DRAFT'], to: 'ASSESSING' },
    { command: 'assessmentPassed', from: ['ASSESSING'], to: 'AWAITING_APPROVAL' },
    { command: 'assessmentBlocked', from: ['ASSESSING'], to: 'BLOCKED' },
    { command: 'evidenceUpdated', from: ['BLOCKED', 'AWAITING_APPROVAL', 'APPROVED'], to: 'ASSESSING' },
    { command: 'approve', from: ['AWAITING_APPROVAL'], to: 'APPROVED' },
    { command: 'reject', from: ['AWAITING_APPROVAL'], to: 'REJECTED' },
    { command: 'deploymentStarted', from: ['APPROVED'], to: 'DEPLOYING' },
    { command: 'deploymentCompleted', from: ['DEPLOYING'], to: 'MONITORING' },
    { command: 'deploymentFailed', from: ['DEPLOYING'], to: 'FAILED' },
    { command: 'completeMonitoring', from: ['MONITORING'], to: 'COMPLETED' },
    { command: 'rollbackRecorded', from: ['MONITORING', 'FAILED'], to: 'ROLLED_BACK' },
    {
      command: 'cancel',
      from: ['DRAFT', 'ASSESSING', 'BLOCKED', 'AWAITING_APPROVAL', 'APPROVED'],
      to: 'CANCELLED',
    },
  ],
});

// ---------- Incident (docs/workflows/incident.md) ----------
export const INCIDENT_STATES = [
  'DETECTED',
  'TRIAGED',
  'INVESTIGATING',
  'MITIGATING',
  'VERIFYING',
  'RESTORED',
  'CLOSED',
] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];
export type IncidentCommand =
  | 'triage'
  | 'startInvestigation'
  | 'mitigationApproved'
  | 'noMitigationNeeded'
  | 'mitigationExecuted'
  | 'mitigationFailed'
  | 'confirmRestoration'
  | 'verificationFailed'
  | 'close'
  | 'reopen'
  | 'dismissAsFalsePositive'
  /** Demo reset only: closes an incident created by a simulated scenario run (guarded in IncidentService). */
  | 'archiveSimulated';

export const incidentMachine = defineMachine<IncidentState, IncidentCommand>({
  name: 'Incident',
  initial: 'DETECTED',
  states: INCIDENT_STATES,
  // CLOSED is not terminal: an incident can be reopened.
  terminal: [],
  transitions: [
    { command: 'triage', from: ['DETECTED'], to: 'TRIAGED' },
    { command: 'startInvestigation', from: ['TRIAGED'], to: 'INVESTIGATING' },
    { command: 'mitigationApproved', from: ['INVESTIGATING'], to: 'MITIGATING' },
    { command: 'noMitigationNeeded', from: ['INVESTIGATING'], to: 'VERIFYING' },
    { command: 'mitigationExecuted', from: ['MITIGATING'], to: 'VERIFYING' },
    { command: 'mitigationFailed', from: ['MITIGATING'], to: 'INVESTIGATING' },
    { command: 'confirmRestoration', from: ['VERIFYING'], to: 'RESTORED' },
    { command: 'verificationFailed', from: ['VERIFYING'], to: 'INVESTIGATING' },
    { command: 'close', from: ['RESTORED'], to: 'CLOSED' },
    { command: 'reopen', from: ['RESTORED', 'CLOSED'], to: 'INVESTIGATING' },
    { command: 'dismissAsFalsePositive', from: ['DETECTED'], to: 'CLOSED' },
    {
      command: 'archiveSimulated',
      from: ['DETECTED', 'TRIAGED', 'INVESTIGATING', 'MITIGATING', 'VERIFYING', 'RESTORED'],
      to: 'CLOSED',
    },
  ],
});

// ---------- Mitigation (docs/workflows/mitigation.md) ----------
export const MITIGATION_STATES = [
  'PROPOSED',
  'AWAITING_APPROVAL',
  'APPROVED',
  'EXECUTING',
  'VERIFIED',
  'REJECTED',
  'CANCELLED',
  'EXPIRED',
  'FAILED',
] as const;
export type MitigationState = (typeof MITIGATION_STATES)[number];
export type MitigationCommand =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'expire'
  | 'evidenceChanged'
  | 'startExecution'
  | 'recordSuccess'
  | 'recordFailure'
  | 'cancel';

export const mitigationMachine = defineMachine<MitigationState, MitigationCommand>({
  name: 'Mitigation',
  initial: 'PROPOSED',
  states: MITIGATION_STATES,
  terminal: ['VERIFIED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'FAILED'],
  transitions: [
    { command: 'submit', from: ['PROPOSED'], to: 'AWAITING_APPROVAL' },
    { command: 'approve', from: ['AWAITING_APPROVAL'], to: 'APPROVED' },
    { command: 'reject', from: ['AWAITING_APPROVAL'], to: 'REJECTED' },
    { command: 'expire', from: ['AWAITING_APPROVAL', 'APPROVED'], to: 'EXPIRED' },
    { command: 'evidenceChanged', from: ['APPROVED'], to: 'AWAITING_APPROVAL' },
    { command: 'startExecution', from: ['APPROVED'], to: 'EXECUTING' },
    { command: 'recordSuccess', from: ['EXECUTING'], to: 'VERIFIED' },
    { command: 'recordFailure', from: ['EXECUTING'], to: 'FAILED' },
    { command: 'cancel', from: ['PROPOSED', 'AWAITING_APPROVAL', 'APPROVED'], to: 'CANCELLED' },
  ],
});

// ---------- Recovery verification (docs/workflows/recovery.md) ----------
export const RECOVERY_STATES = ['NOT_READY', 'READY', 'FAILED', 'CONFIRMED'] as const;
export type RecoveryState = (typeof RECOVERY_STATES)[number];
export type RecoveryCommand = 'allChecksPassed' | 'checkInvalidated' | 'checkFailed' | 'confirm' | 'newRound';

export const recoveryMachine = defineMachine<RecoveryState, RecoveryCommand>({
  name: 'RecoveryVerification',
  initial: 'NOT_READY',
  states: RECOVERY_STATES,
  terminal: ['CONFIRMED'],
  transitions: [
    { command: 'allChecksPassed', from: ['NOT_READY'], to: 'READY' },
    { command: 'checkInvalidated', from: ['READY'], to: 'NOT_READY' },
    { command: 'checkFailed', from: ['NOT_READY', 'READY'], to: 'FAILED' },
    { command: 'confirm', from: ['READY'], to: 'CONFIRMED' },
    { command: 'newRound', from: ['FAILED'], to: 'NOT_READY' },
  ],
});
