import { describe, expect, it } from 'vitest';
import {
  addEvidence,
  applyAssessment,
  approve,
  cancel,
  createRelease,
  inputHash,
  reject,
  remainingApprovalRoles,
  submitForAssessment,
} from '../../../../src/modules/release/domain/release';
import type { Release, ReleaseEvidence } from '../../../../src/modules/release/domain/types';
import type { RiskAssessment } from '../../../../src/modules/risk/domain/risk-engine';
import type { Role } from '../../../../src/platform/authorization/roles';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const CREATOR = 'dev-1';

const draft = (): Release =>
  createRelease(
    {
      name: 'Booking 2.4',
      description: 'Connection handling',
      serviceIds: ['booking'],
      jiraIssues: [{ key: 'NEX-1', summary: 'Pool', status: 'Done' }],
      tags: ['db-connection'],
      changeProfile: {
        complexity: 'MEDIUM',
        hasDbMigration: true,
        dbMigrationReversible: true,
        requiredQaSuites: [],
      },
      plannedStart: null,
    },
    { id: 'rel-1', actorId: CREATOR, now: NOW },
  );

const assessment = (decision: 'ELIGIBLE' | 'BLOCKED'): RiskAssessment => ({
  score: 20,
  band: 'LOW',
  decision,
  blockingReasons: decision === 'BLOCKED' ? ['G1: missing'] : [],
  factors: [],
  gateResults: [],
  historicalWarnings: [],
  missingEvidence: [],
  configVersion: 1,
  computedAt: NOW.toISOString(),
});

const evidence = (id: string, kind: ReleaseEvidence['kind'] = 'LOAD_TEST'): ReleaseEvidence => ({
  id,
  kind,
  outcome: 'PASSED',
  summary: 'ok',
  source: 'USER',
  submittedBy: 'qa-1',
  submittedAt: NOW.toISOString(),
});

const awaiting = (): Release => applyAssessment(submitForAssessment(draft()), assessment('ELIGIBLE'));
const approver = (accountId: string, roles: Role[], required: Role[] = ['RELEASE_MANAGER']) => ({
  accountId,
  roles,
  requiredRoles: required,
  now: NOW,
  policyVersion: 1,
});

describe('release aggregate (docs/workflows/release.md)', () => {
  it('creates a DRAFT with sanitized fields and no assessment', () => {
    const r = draft();
    expect(r).toMatchObject({
      status: 'DRAFT',
      createdBy: CREATOR,
      assessment: null,
      approvals: [],
      version: 0,
    });
  });

  it('rejects a release without services', () => {
    expect(() =>
      createRelease({ ...draft(), serviceIds: [] }, { id: 'x', actorId: CREATOR, now: NOW }),
    ).toThrow(/at least one service/);
  });

  it('assessment outcome decides BLOCKED vs AWAITING_APPROVAL', () => {
    expect(applyAssessment(submitForAssessment(draft()), assessment('BLOCKED')).status).toBe('BLOCKED');
    const r = awaiting();
    expect(r.status).toBe('AWAITING_APPROVAL');
    expect(r.assessmentHash).toBe(inputHash(r));
  });

  it('cannot submit twice (invalid transition)', () => {
    expect(() => submitForAssessment(awaiting())).toThrow(/not allowed/);
  });

  describe('evidence (invariant R4)', () => {
    it('in DRAFT, evidence is added without a transition', () => {
      const { release, reassess } = addEvidence(draft(), evidence('e1'));
      expect(release.status).toBe('DRAFT');
      expect(reassess).toBe(false);
    });

    it('after assessment, new evidence invalidates approvals and returns to ASSESSING', () => {
      const partly = approve(
        awaiting(),
        approver('rm-1', ['RELEASE_MANAGER'], ['RELEASE_MANAGER', 'ENG_MANAGER']),
      );
      expect(partly.approvals).toHaveLength(1);
      const { release, reassess } = addEvidence(partly, evidence('e2'));
      expect(reassess).toBe(true);
      expect(release.status).toBe('ASSESSING');
      expect(release.approvals).toEqual([]);
      expect(release.assessmentHash).not.toBe(inputHash(release));
    });

    it('evidence on an APPROVED release invalidates the approval', () => {
      const approved = approve(awaiting(), approver('rm-1', ['RELEASE_MANAGER']));
      expect(approved.status).toBe('APPROVED');
      expect(addEvidence(approved, evidence('e3')).release.status).toBe('ASSESSING');
    });

    it('evidence is refused on terminal or deploying releases', () => {
      const rejected = reject(awaiting(), 'rm-1', 'Not ready for prod yet', NOW);
      expect(() => addEvidence(rejected, evidence('e4'))).toThrow(/cannot accept evidence/);
    });

    it('caps evidence at 50 items and rejects duplicate ids', () => {
      let r = draft();
      for (let i = 0; i < 50; i += 1) r = addEvidence(r, evidence(`e${i}`)).release;
      expect(() => addEvidence(r, evidence('e50'))).toThrow(/at most 50/);
      expect(() => addEvidence(draft(), evidence('dup')).release).not.toThrow();
      const once = addEvidence(draft(), evidence('dup')).release;
      expect(() => addEvidence(once, evidence('dup'))).toThrow(/already/);
    });
  });

  describe('approval (invariants R2, R3)', () => {
    it('AC: the creator cannot approve their own release (SoD)', () => {
      expect(() => approve(awaiting(), approver(CREATOR, ['RELEASE_MANAGER']))).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN' }),
      );
    });

    it('requires every policy role, each from a different approver', () => {
      const required: Role[] = ['RELEASE_MANAGER', 'ENG_MANAGER'];
      const both = approver('boss', ['RELEASE_MANAGER', 'ENG_MANAGER'], required);
      const r1 = approve(awaiting(), both);
      expect(r1.status).toBe('AWAITING_APPROVAL');
      expect(r1.approvals[0]?.satisfiedRoles).toEqual(['RELEASE_MANAGER']);
      expect(remainingApprovalRoles(r1, required)).toEqual(['ENG_MANAGER']);
      expect(() => approve(r1, both)).toThrow(/already approved/);
      const r2 = approve(r1, approver('em-1', ['ENG_MANAGER'], required));
      expect(r2.status).toBe('APPROVED');
    });

    it('refuses approvers whose roles do not match a remaining requirement', () => {
      expect(() => approve(awaiting(), approver('qa-1', ['QA']))).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN' }),
      );
    });

    it('refuses approval when not awaiting approval (BLOCKED / DRAFT)', () => {
      const blocked = applyAssessment(submitForAssessment(draft()), assessment('BLOCKED'));
      expect(() => approve(blocked, approver('rm-1', ['RELEASE_MANAGER']))).toThrow(
        expect.objectContaining({ code: 'INVALID_TRANSITION' }),
      );
      expect(() => approve(draft(), approver('rm-1', ['RELEASE_MANAGER']))).toThrow(
        expect.objectContaining({ code: 'INVALID_TRANSITION' }),
      );
    });

    it('refuses approval against a stale assessment (R1)', () => {
      const stale: Release = { ...awaiting(), tags: ['changed'] };
      expect(() => approve(stale, approver('rm-1', ['RELEASE_MANAGER']))).toThrow(
        expect.objectContaining({ code: 'PRECONDITION_FAILED' }),
      );
    });

    it('records the evidence hash and policy version on each approval', () => {
      const r = approve(awaiting(), approver('rm-1', ['RELEASE_MANAGER']));
      expect(r.approvals[0]).toMatchObject({
        accountId: 'rm-1',
        policyVersion: 1,
        evidenceHash: r.assessmentHash,
      });
    });
  });

  describe('reject and cancel', () => {
    it('reject requires a reason of at least 10 characters', () => {
      expect(() => reject(awaiting(), 'rm-1', 'no', NOW)).toThrow(/at least 10/);
      expect(reject(awaiting(), 'rm-1', 'Load test is not representative', NOW).status).toBe('REJECTED');
    });

    it('cancel is allowed before deployment and terminal afterwards (R5)', () => {
      const c = cancel(draft(), CREATOR, 'Superseded by 2.5', NOW);
      expect(c.status).toBe('CANCELLED');
      expect(() => cancel(c, CREATOR, 'Again please', NOW)).toThrow(/not allowed/);
    });
  });

  it('input hash is order-independent for evidence and changes when inputs change', () => {
    const a = addEvidence(addEvidence(draft(), evidence('x')).release, evidence('y')).release;
    const b = addEvidence(addEvidence(draft(), evidence('y')).release, evidence('x')).release;
    expect(inputHash(a)).toBe(inputHash(b));
    expect(inputHash({ ...a, serviceIds: ['other'] })).not.toBe(inputHash(a));
  });
});

describe('evidence submitter rules', () => {
  it('restricts gate-relaxing attestations', async () => {
    const { assertMaySubmitEvidence } = await import('../../../../src/modules/release/domain/release');
    const r = draft();
    expect(() =>
      assertMaySubmitEvidence(r, 'RISK_ACCEPTANCE', { accountId: 'qa-1', roles: ['QA'] }),
    ).toThrow();
    expect(() =>
      assertMaySubmitEvidence(r, 'RISK_ACCEPTANCE', { accountId: 'em-1', roles: ['ENG_MANAGER'] }),
    ).not.toThrow();
    expect(() =>
      assertMaySubmitEvidence(r, 'PREVENTION_DONE', { accountId: CREATOR, roles: ['RELEASE_MANAGER'] }),
    ).toThrow(expect.objectContaining({ reasons: [expect.stringMatching(/release creator/)] }));
    expect(() => assertMaySubmitEvidence(r, 'LOAD_TEST', { accountId: 'qa-1', roles: ['QA'] })).not.toThrow();
  });
});

describe('deployment phases (docs/workflows/release.md)', () => {
  it('APPROVED -> DEPLOYING -> MONITORING, failure and rollback paths', async () => {
    const { applyDeploymentPhase } = await import('../../../../src/modules/release/domain/release');
    const approved = approve(awaiting(), approver('rm-1', ['RELEASE_MANAGER']));
    const deploying = applyDeploymentPhase(approved, 'STARTED', NOW)!;
    expect(deploying.status).toBe('DEPLOYING');
    expect(applyDeploymentPhase(deploying, 'COMPLETED', NOW)?.status).toBe('MONITORING');
    const failed = applyDeploymentPhase(deploying, 'FAILED', NOW)!;
    expect(failed.status).toBe('FAILED');
    expect(applyDeploymentPhase(failed, 'ROLLED_BACK', NOW)?.status).toBe('ROLLED_BACK');
  });

  it('a deployment of an unapproved release does not move it', async () => {
    const { applyDeploymentPhase } = await import('../../../../src/modules/release/domain/release');
    expect(applyDeploymentPhase(draft(), 'STARTED', NOW)).toBeNull();
    expect(applyDeploymentPhase(awaiting(), 'COMPLETED', NOW)).toBeNull();
  });
});
