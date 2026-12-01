import { describe, expect, it } from 'vitest';
import {
  approve,
  assessMitigationRisk,
  cancel,
  incidentStateHash,
  propose,
  recordExecution,
  refreshValidity,
  reject,
  remainingRoles,
  startExecution,
  type MitigationProposal,
} from '../../../../src/modules/mitigation/domain/mitigation';
import type { Incident } from '../../../../src/modules/incident/domain/types';

const NOW = new Date('2026-12-02T10:00:00.000Z');
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const incident = {
  evidence: [{ id: 'e1' }],
  suspectedCauses: [{ id: 'deployment:d1', status: 'HYPOTHESIS' }],
} as unknown as Incident;
const HASH = incidentStateHash(incident);

const base = (): MitigationProposal =>
  propose(
    {
      incidentId: 'inc-1',
      type: 'ROLLBACK',
      description: 'Roll back Booking API to 2.3.9',
      riskNote: 'Reverts pool sizing change',
      evidenceRefs: ['e1'],
      requiredRoles: ['RELEASE_MANAGER', 'INCIDENT_COMMANDER'],
      risk: { level: 'MEDIUM', warnings: [] },
      evidenceHash: HASH,
      ttlMinutes: 60,
    },
    { id: 'mit-1', actorId: 'devops-1', now: NOW },
  );

const ok = (
  p: MitigationProposal,
  id: string,
  roles: ('RELEASE_MANAGER' | 'INCIDENT_COMMANDER' | 'QA')[],
  at = NOW,
) => approve(p, { accountId: id, roles, now: at, currentHash: HASH });

describe('mitigation proposal (docs/workflows/mitigation.md)', () => {
  it('is submitted for approval on creation with an expiry', () => {
    expect(base()).toMatchObject({
      status: 'AWAITING_APPROVAL',
      proposedBy: 'devops-1',
      expiresAt: later(60).toISOString(),
      approvals: [],
    });
  });

  it('M1: the proposer cannot approve; M3: all required roles from distinct people', () => {
    expect(() => ok(base(), 'devops-1', ['RELEASE_MANAGER'])).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
    const one = ok(base(), 'rm-1', ['RELEASE_MANAGER', 'INCIDENT_COMMANDER']);
    expect(one.status).toBe('AWAITING_APPROVAL');
    expect(remainingRoles(one)).toEqual(['INCIDENT_COMMANDER']);
    expect(() => ok(one, 'rm-1', ['INCIDENT_COMMANDER'])).toThrow(/already approved/);
    const both = ok(one, 'ic-1', ['INCIDENT_COMMANDER']);
    expect(both.status).toBe('APPROVED');
  });

  it('roles that do not match a remaining requirement are refused (Scenario 5)', () => {
    expect(() => ok(base(), 'qa-1', ['QA'])).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('M2: approval against a changed incident state is refused (stale)', () => {
    expect(() =>
      approve(base(), { accountId: 'rm-1', roles: ['RELEASE_MANAGER'], now: NOW, currentHash: 'different' }),
    ).toThrow(expect.objectContaining({ code: 'PRECONDITION_FAILED' }));
  });

  describe('validity refresh (expiry and invalidation)', () => {
    it('expires at expiresAt (boundary inclusive) while awaiting or approved', () => {
      expect(refreshValidity(base(), HASH, later(59)).changed).toBeNull();
      const r = refreshValidity(base(), HASH, later(60));
      expect(r).toMatchObject({ changed: 'expired', proposal: { status: 'EXPIRED' } });
      const approved = ok(ok(base(), 'rm-1', ['RELEASE_MANAGER']), 'ic-1', ['INCIDENT_COMMANDER']);
      expect(refreshValidity(approved, HASH, later(61)).proposal.status).toBe('EXPIRED');
    });

    it('new evidence clears collected approvals (awaiting) and sends an APPROVED proposal back for approval', () => {
      const partly = ok(base(), 'rm-1', ['RELEASE_MANAGER']);
      const r1 = refreshValidity(partly, 'new-hash', later(5));
      expect(r1).toMatchObject({
        changed: 'invalidated',
        proposal: { status: 'AWAITING_APPROVAL', approvals: [], evidenceHash: 'new-hash', invalidations: 1 },
      });
      const approved = ok(partly, 'ic-1', ['INCIDENT_COMMANDER']);
      const r2 = refreshValidity(approved, 'new-hash', later(5));
      expect(r2.proposal).toMatchObject({ status: 'AWAITING_APPROVAL', approvals: [] });
    });

    it('does nothing for terminal or executing proposals', () => {
      const rejected = reject(base(), 'rm-1', 'Too risky right now', NOW);
      expect(refreshValidity(rejected, 'x', later(100)).changed).toBeNull();
    });
  });

  describe('execution (M4, humans execute)', () => {
    const approved = () => ok(ok(base(), 'rm-1', ['RELEASE_MANAGER']), 'ic-1', ['INCIDENT_COMMANDER']);

    it('start then record success => VERIFIED; failure => FAILED', () => {
      const ex = startExecution(approved(), 'devops-2', HASH, later(10));
      expect(ex).toMatchObject({ status: 'EXECUTING', execution: { by: 'devops-2' } });
      expect(recordExecution(ex, 'devops-2', 'SUCCESS', 'Rolled back at 10:12', later(20))).toMatchObject({
        status: 'VERIFIED',
        execution: { outcome: 'SUCCESS', summary: 'Rolled back at 10:12' },
      });
      expect(recordExecution(ex, 'devops-2', 'FAILURE', 'Rollback script failed', later(20)).status).toBe(
        'FAILED',
      );
    });

    it('cannot start before approval, after expiry, or against a changed incident state', () => {
      expect(() => startExecution(base(), 'devops-2', HASH, NOW)).toThrow(/not allowed/);
      expect(() => startExecution(approved(), 'devops-2', HASH, later(61))).toThrow(
        expect.objectContaining({ code: 'PRECONDITION_FAILED' }),
      );
      expect(() => startExecution(approved(), 'devops-2', 'changed', later(5))).toThrow(
        expect.objectContaining({ code: 'PRECONDITION_FAILED' }),
      );
    });

    it('requires a result summary', () => {
      const ex = startExecution(approved(), 'devops-2', HASH, later(10));
      expect(() => recordExecution(ex, 'devops-2', 'SUCCESS', '', later(11))).toThrow(/summary/);
    });
  });

  it('reject and cancel need reasons', () => {
    expect(() => reject(base(), 'rm-1', 'no', NOW)).toThrow(/reason/);
    expect(cancel(base(), 'devops-1', 'Superseded by forward fix', NOW).status).toBe('CANCELLED');
  });
});

describe('mitigation risk (FR-D7)', () => {
  it('rollback with an irreversible DB migration is HIGH with a warning', () => {
    expect(assessMitigationRisk('ROLLBACK', { migrationIrreversible: true, severity: 'P1' })).toEqual({
      level: 'HIGH',
      warnings: [
        'The release being rolled back contains a database migration that is not confirmed reversible.',
      ],
    });
  });
  it('baselines by type; unknown migration status adds a caution', () => {
    expect(
      assessMitigationRisk('FEATURE_DISABLE', { migrationIrreversible: false, severity: 'P2' }).level,
    ).toBe('LOW');
    expect(assessMitigationRisk('FORWARD_FIX', { migrationIrreversible: null, severity: 'P1' }).level).toBe(
      'HIGH',
    );
    const r = assessMitigationRisk('ROLLBACK', { migrationIrreversible: null, severity: 'P2' });
    expect(r.level).toBe('MEDIUM');
    expect(r.warnings[0]).toMatch(/unknown/);
  });
});

describe('incident state hash', () => {
  it('changes when evidence or cause decisions change, independent of order', () => {
    const a = { evidence: [{ id: 'e1' }, { id: 'e2' }], suspectedCauses: [] } as unknown as Incident;
    const b = { evidence: [{ id: 'e2' }, { id: 'e1' }], suspectedCauses: [] } as unknown as Incident;
    expect(incidentStateHash(a)).toBe(incidentStateHash(b));
    expect(incidentStateHash(incident)).not.toBe(
      incidentStateHash({
        ...incident,
        suspectedCauses: [{ id: 'deployment:d1', status: 'CONFIRMED' }],
      } as unknown as Incident),
    );
  });
});
