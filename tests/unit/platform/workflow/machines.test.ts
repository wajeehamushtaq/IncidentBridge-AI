import { describe, expect, it } from 'vitest';
import { allowedCommands, resolveTransition } from '../../../../src/platform/workflow/engine';
import {
  incidentMachine,
  mitigationMachine,
  recoveryMachine,
  releaseMachine,
} from '../../../../src/platform/workflow/machines';

const to = <S extends string, C extends string>(
  m: Parameters<typeof resolveTransition<S, C>>[0],
  from: S,
  cmd: C,
): S | 'INVALID' => {
  const r = resolveTransition(m, from, cmd);
  return r.ok ? r.data.to : 'INVALID';
};

describe('Release workflow (docs/workflows/release.md)', () => {
  it('happy path DRAFT -> COMPLETED', () => {
    expect(to(releaseMachine, 'DRAFT', 'submitForAssessment')).toBe('ASSESSING');
    expect(to(releaseMachine, 'ASSESSING', 'assessmentPassed')).toBe('AWAITING_APPROVAL');
    expect(to(releaseMachine, 'AWAITING_APPROVAL', 'approve')).toBe('APPROVED');
    expect(to(releaseMachine, 'APPROVED', 'deploymentStarted')).toBe('DEPLOYING');
    expect(to(releaseMachine, 'DEPLOYING', 'deploymentCompleted')).toBe('MONITORING');
    expect(to(releaseMachine, 'MONITORING', 'completeMonitoring')).toBe('COMPLETED');
  });

  it('blocked release returns to assessment when evidence changes', () => {
    expect(to(releaseMachine, 'ASSESSING', 'assessmentBlocked')).toBe('BLOCKED');
    expect(to(releaseMachine, 'BLOCKED', 'evidenceUpdated')).toBe('ASSESSING');
  });

  it('evidence change after approval invalidates approval (back to ASSESSING)', () => {
    expect(to(releaseMachine, 'APPROVED', 'evidenceUpdated')).toBe('ASSESSING');
  });

  it('cannot approve a BLOCKED or DRAFT release', () => {
    expect(to(releaseMachine, 'BLOCKED', 'approve')).toBe('INVALID');
    expect(to(releaseMachine, 'DRAFT', 'approve')).toBe('INVALID');
  });

  it('failure and rollback paths', () => {
    expect(to(releaseMachine, 'DEPLOYING', 'deploymentFailed')).toBe('FAILED');
    expect(to(releaseMachine, 'FAILED', 'rollbackRecorded')).toBe('ROLLED_BACK');
    expect(to(releaseMachine, 'MONITORING', 'rollbackRecorded')).toBe('ROLLED_BACK');
  });

  it('terminal states are immutable (invariant R5)', () => {
    for (const s of ['COMPLETED', 'REJECTED', 'CANCELLED', 'ROLLED_BACK'] as const) {
      expect(allowedCommands(releaseMachine, s)).toEqual([]);
    }
  });

  it('cannot cancel once deploying', () => {
    expect(to(releaseMachine, 'DEPLOYING', 'cancel')).toBe('INVALID');
  });
});

describe('Incident workflow (docs/workflows/incident.md)', () => {
  it('happy path DETECTED -> CLOSED', () => {
    expect(to(incidentMachine, 'DETECTED', 'triage')).toBe('TRIAGED');
    expect(to(incidentMachine, 'TRIAGED', 'startInvestigation')).toBe('INVESTIGATING');
    expect(to(incidentMachine, 'INVESTIGATING', 'mitigationApproved')).toBe('MITIGATING');
    expect(to(incidentMachine, 'MITIGATING', 'mitigationExecuted')).toBe('VERIFYING');
    expect(to(incidentMachine, 'VERIFYING', 'confirmRestoration')).toBe('RESTORED');
    expect(to(incidentMachine, 'RESTORED', 'close')).toBe('CLOSED');
  });

  it('supports reopen, failed verification and no-mitigation investigation', () => {
    expect(to(incidentMachine, 'CLOSED', 'reopen')).toBe('INVESTIGATING');
    expect(to(incidentMachine, 'RESTORED', 'reopen')).toBe('INVESTIGATING');
    expect(to(incidentMachine, 'VERIFYING', 'verificationFailed')).toBe('INVESTIGATING');
    expect(to(incidentMachine, 'INVESTIGATING', 'noMitigationNeeded')).toBe('VERIFYING');
    expect(to(incidentMachine, 'MITIGATING', 'mitigationFailed')).toBe('INVESTIGATING');
  });

  it('cannot restore without going through VERIFYING', () => {
    expect(to(incidentMachine, 'INVESTIGATING', 'confirmRestoration')).toBe('INVALID');
    expect(to(incidentMachine, 'MITIGATING', 'confirmRestoration')).toBe('INVALID');
  });

  it('cannot close before restoration (except false-positive dismissal)', () => {
    expect(to(incidentMachine, 'VERIFYING', 'close')).toBe('INVALID');
    expect(to(incidentMachine, 'DETECTED', 'dismissAsFalsePositive')).toBe('CLOSED');
  });
});

describe('Mitigation workflow (docs/workflows/mitigation.md)', () => {
  it('happy path PROPOSED -> VERIFIED', () => {
    expect(to(mitigationMachine, 'PROPOSED', 'submit')).toBe('AWAITING_APPROVAL');
    expect(to(mitigationMachine, 'AWAITING_APPROVAL', 'approve')).toBe('APPROVED');
    expect(to(mitigationMachine, 'APPROVED', 'startExecution')).toBe('EXECUTING');
    expect(to(mitigationMachine, 'EXECUTING', 'recordSuccess')).toBe('VERIFIED');
  });

  it('rejection, expiry, invalidation, failure, cancellation', () => {
    expect(to(mitigationMachine, 'AWAITING_APPROVAL', 'reject')).toBe('REJECTED');
    expect(to(mitigationMachine, 'APPROVED', 'expire')).toBe('EXPIRED');
    expect(to(mitigationMachine, 'APPROVED', 'evidenceChanged')).toBe('AWAITING_APPROVAL');
    expect(to(mitigationMachine, 'EXECUTING', 'recordFailure')).toBe('FAILED');
    expect(to(mitigationMachine, 'PROPOSED', 'cancel')).toBe('CANCELLED');
  });

  it('cannot execute without approval or cancel while executing', () => {
    expect(to(mitigationMachine, 'AWAITING_APPROVAL', 'startExecution')).toBe('INVALID');
    expect(to(mitigationMachine, 'EXECUTING', 'cancel')).toBe('INVALID');
  });
});

describe('Recovery workflow (docs/workflows/recovery.md)', () => {
  it('ready -> confirmed; failure -> new round', () => {
    expect(to(recoveryMachine, 'NOT_READY', 'allChecksPassed')).toBe('READY');
    expect(to(recoveryMachine, 'READY', 'confirm')).toBe('CONFIRMED');
    expect(to(recoveryMachine, 'READY', 'checkFailed')).toBe('FAILED');
    expect(to(recoveryMachine, 'FAILED', 'newRound')).toBe('NOT_READY');
    expect(to(recoveryMachine, 'READY', 'checkInvalidated')).toBe('NOT_READY');
  });

  it('cannot confirm while NOT_READY (no bypass)', () => {
    expect(to(recoveryMachine, 'NOT_READY', 'confirm')).toBe('INVALID');
  });
});
