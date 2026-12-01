import { describe, expect, it } from 'vitest';
import type { ReleaseEvidence } from '../../../../src/modules/release/domain/types';
import { assessRisk, bandFor, type RiskInput } from '../../../../src/modules/risk/domain/risk-engine';
import { createDefaultConfiguration } from '../../../../src/platform/configuration/defaults';
import type { OrganizationConfiguration } from '../../../../src/platform/configuration/schema';

const NOW = new Date('2026-12-01T10:00:00.000Z');

const config = (): OrganizationConfiguration => {
  const c = createDefaultConfiguration({ adminAccountId: 'a', organizationName: 'NexaWork' });
  c.teams = [{ id: 'dev', name: 'Dev', memberAccountIds: [] }];
  const svc = (id: string, dependsOn: string[] = []) => ({
    id,
    name: id,
    tier: 1 as const,
    customerFacing: true,
    ownerTeamId: 'dev',
    ownerAccountIds: [],
    dependsOn,
  });
  // portal -> booking -> db ; auth standalone ; notify -> booking
  c.services = [
    svc('db'),
    svc('booking', ['db']),
    svc('portal', ['booking']),
    svc('notify', ['booking']),
    svc('auth'),
  ];
  return c;
};

const ev = (
  kind: ReleaseEvidence['kind'],
  outcome: ReleaseEvidence['outcome'],
  extra: Partial<ReleaseEvidence> = {},
) =>
  ({
    id: `${kind}-${outcome}-${extra.suiteId ?? ''}`,
    kind,
    outcome,
    summary: '',
    source: 'USER',
    submittedBy: 'u',
    submittedAt: NOW.toISOString(),
    ...extra,
  }) as ReleaseEvidence;

/** A low-risk, fully evidenced baseline. */
const input = (over: Partial<RiskInput['release']> = {}, cfg = config()): RiskInput => ({
  release: {
    serviceIds: ['auth'],
    tags: [],
    changeProfile: {
      complexity: 'LOW',
      hasDbMigration: false,
      dbMigrationReversible: null,
      requiredQaSuites: ['regression'],
    },
    plannedStart: '2026-12-02T10:00:00.000Z',
    evidence: [ev('QA_RESULT', 'PASSED', { suiteId: 'regression' }), ev('ROLLBACK_PLAN', 'PASSED')],
    ...over,
  },
  config: cfg,
  configVersion: 3,
  history: { status: 'AVAILABLE', incidents: [], preventionActions: [] },
  now: NOW,
});

const factor = (a: ReturnType<typeof assessRisk>, key: string) => a.factors.find((f) => f.key === key)!;

describe('risk engine v1 (docs/specifications/release-guard.md)', () => {
  it('baseline: low complexity, fully evidenced, no dependents => LOW and ELIGIBLE', () => {
    const a = assessRisk(input());
    expect(a.score).toBe(3); // complexity 15*0.2 = 3
    expect(a.band).toBe('LOW');
    expect(a.decision).toBe('ELIGIBLE');
    expect(a.configVersion).toBe(3);
    expect(a.factors.every((f) => f.status === 'KNOWN')).toBe(true);
  });

  it('is deterministic for identical inputs', () => {
    expect(assessRisk(input())).toEqual(assessRisk(input()));
  });

  describe('missing evidence is UNKNOWN, never low risk (rule 10)', () => {
    it('AC: unknown qa_coverage (weight 20, penalty 0.7) contributes 14', () => {
      const a = assessRisk(input({ evidence: [ev('ROLLBACK_PLAN', 'PASSED')] }));
      const f = factor(a, 'qa_coverage');
      expect(f).toMatchObject({ status: 'UNKNOWN', contribution: 14 });
      expect(f.explanation).toMatch(/Unknown: no QA evidence/);
      expect(a.missingEvidence.map((m) => m.factor)).toContain('qa_coverage');
    });

    it('unknown complexity, db migration and timing each use the penalty', () => {
      const a = assessRisk(
        input({
          changeProfile: {
            complexity: 'UNKNOWN',
            hasDbMigration: null,
            dbMigrationReversible: null,
            requiredQaSuites: ['regression'],
          },
          plannedStart: null,
        }),
      );
      expect(factor(a, 'change_complexity')).toMatchObject({ status: 'UNKNOWN', contribution: 10.5 });
      expect(factor(a, 'db_migration')).toMatchObject({ status: 'UNKNOWN', contribution: 10.5 });
      expect(factor(a, 'business_timing')).toMatchObject({ status: 'UNKNOWN', contribution: 3.5 });
    });

    it('services missing from the registry make dependency impact UNKNOWN', () => {
      expect(factor(assessRisk(input({ serviceIds: ['ghost'] })), 'dependency_impact').status).toBe(
        'UNKNOWN',
      );
    });

    it('unavailable history makes recurrence UNKNOWN', () => {
      const i = input();
      i.history = { status: 'UNAVAILABLE' };
      expect(factor(assessRisk(i), 'historical_recurrence')).toMatchObject({
        status: 'UNKNOWN',
        contribution: 14,
      });
    });
  });

  describe('factor values', () => {
    it('change complexity levels', () => {
      expect(
        factor(
          assessRisk(input({ changeProfile: { ...input().release.changeProfile, complexity: 'MEDIUM' } })),
          'change_complexity',
        ).value,
      ).toBe(0.5);
      expect(
        factor(
          assessRisk(input({ changeProfile: { ...input().release.changeProfile, complexity: 'HIGH' } })),
          'change_complexity',
        ).value,
      ).toBe(1);
    });

    it('qa coverage = share of required suites without a passing result (latest result per suite wins)', () => {
      const cp = { ...input().release.changeProfile, requiredQaSuites: ['regression', 'smoke'] };
      const half = assessRisk(input({ changeProfile: cp }));
      expect(factor(half, 'qa_coverage').value).toBe(0.5);
      const failedLater = assessRisk(
        input({
          changeProfile: cp,
          evidence: [
            ev('QA_RESULT', 'PASSED', { suiteId: 'regression', submittedAt: '2026-12-01T08:00:00.000Z' }),
            ev('QA_RESULT', 'FAILED', { suiteId: 'regression', submittedAt: '2026-12-01T09:00:00.000Z' }),
            ev('QA_RESULT', 'PASSED', { suiteId: 'smoke' }),
          ],
        }),
      );
      expect(factor(failedLater, 'qa_coverage').value).toBe(0.5);
    });

    it('qa coverage with no declared suites: any passing QA result covers it', () => {
      const cp = { ...input().release.changeProfile, requiredQaSuites: [] };
      expect(factor(assessRisk(input({ changeProfile: cp })), 'qa_coverage').value).toBe(0);
      expect(
        factor(assessRisk(input({ changeProfile: cp, evidence: [ev('QA_RESULT', 'FAILED')] })), 'qa_coverage')
          .value,
      ).toBe(1);
    });

    it('db migration: irreversible 1.0, reversible 0.5, none 0', () => {
      const cp = input().release.changeProfile;
      expect(
        factor(
          assessRisk(input({ changeProfile: { ...cp, hasDbMigration: true, dbMigrationReversible: false } })),
          'db_migration',
        ).value,
      ).toBe(1);
      expect(
        factor(
          assessRisk(input({ changeProfile: { ...cp, hasDbMigration: true, dbMigrationReversible: null } })),
          'db_migration',
        ).value,
      ).toBe(1);
      expect(
        factor(
          assessRisk(input({ changeProfile: { ...cp, hasDbMigration: true, dbMigrationReversible: true } })),
          'db_migration',
        ).value,
      ).toBe(0.5);
    });

    it('dependency impact counts transitive dependents over other registered services', () => {
      // db is depended on by booking, and transitively by portal and notify: 3 of the 4 other services
      expect(factor(assessRisk(input({ serviceIds: ['db'] })), 'dependency_impact').value).toBe(0.75);
      expect(factor(assessRisk(input({ serviceIds: ['portal'] })), 'dependency_impact').value).toBe(0);
    });

    it('rollback readiness: tested 0, documented 0.5, missing or failed 1', () => {
      expect(
        factor(
          assessRisk(
            input({
              evidence: [ev('QA_RESULT', 'PASSED', { suiteId: 'regression' }), ev('ROLLBACK_PLAN', 'INFO')],
            }),
          ),
          'rollback_readiness',
        ).value,
      ).toBe(0.5);
      expect(
        factor(
          assessRisk(input({ evidence: [ev('QA_RESULT', 'PASSED', { suiteId: 'regression' })] })),
          'rollback_readiness',
        ).value,
      ).toBe(1);
      expect(
        factor(
          assessRisk(
            input({
              evidence: [ev('QA_RESULT', 'PASSED', { suiteId: 'regression' }), ev('ROLLBACK_PLAN', 'FAILED')],
            }),
          ),
          'rollback_readiness',
        ).value,
      ).toBe(1);
    });

    it('business timing: inside a configured freeze window => 1', () => {
      const cfg = config();
      cfg.riskConfig.freezeWindows = [
        { name: 'Holiday freeze', start: '2026-12-20T00:00:00.000Z', end: '2027-01-02T00:00:00.000Z' },
      ];
      const f = factor(
        assessRisk(input({ plannedStart: '2026-12-24T12:00:00.000Z' }, cfg)),
        'business_timing',
      );
      expect(f.value).toBe(1);
      expect(f.explanation).toMatch(/Holiday freeze/);
    });
  });

  describe('historical recurrence (closed loop, Scenario 1)', () => {
    const withHistory = (over: Partial<RiskInput['release']> = {}): RiskInput => ({
      ...input({ serviceIds: ['booking'], tags: ['db-connection'], ...over }),
      history: {
        status: 'AVAILABLE',
        incidents: [
          {
            id: 'INC-1',
            title: 'Connection pool exhaustion',
            serviceIds: ['booking'],
            tags: ['db-connection'],
            occurredAt: '2026-10-01T00:00:00.000Z',
            severity: 'P1',
          },
          {
            id: 'INC-OLD',
            title: 'Old',
            serviceIds: ['booking'],
            tags: ['db-connection'],
            occurredAt: '2025-01-01T00:00:00.000Z',
            severity: 'P2',
          },
          {
            id: 'INC-OTHER',
            title: 'UI bug',
            serviceIds: ['booking'],
            tags: ['ui'],
            occurredAt: '2026-11-01T00:00:00.000Z',
            severity: 'P3',
          },
        ],
        preventionActions: [
          { id: 'PA-1', title: 'Pool limits load test', serviceId: 'booking', status: 'OPEN' },
        ],
      },
    });

    it('counts only same-service, same-tag incidents in the last 180 days and warns with links', () => {
      const a = assessRisk(withHistory());
      const f = factor(a, 'historical_recurrence');
      expect(f.value).toBe(0.75); // 0.5 * 1 incident + 0.25 * 1 open prevention action
      expect(f.evidenceRefs).toEqual(['INC-1', 'PA-1']);
      expect(a.historicalWarnings).toEqual([
        expect.objectContaining({ incidentId: 'INC-1', title: 'Connection pool exhaustion' }),
      ]);
    });

    it('gate G2 blocks while prevention is open and no risk acceptance exists', () => {
      const a = assessRisk(withHistory());
      expect(a.decision).toBe('BLOCKED');
      expect(a.gateResults.find((g) => g.gateId === 'g2-recurrence-prevention')?.status).toBe('UNKNOWN');
    });

    it('releases without the shared tag are not matched', () => {
      expect(factor(assessRisk(withHistory({ tags: [] })), 'historical_recurrence').value).toBe(0.25);
    });
  });

  describe('gates override the numeric score (rule 10)', () => {
    it('AC: LOW score but a mandatory gate UNKNOWN => BLOCKED, gate listed first', () => {
      const a = assessRisk(
        input({
          changeProfile: {
            complexity: 'LOW',
            hasDbMigration: true,
            dbMigrationReversible: true,
            requiredQaSuites: ['regression'],
          },
        }),
      );
      expect(a.band).toBe('LOW');
      expect(a.decision).toBe('BLOCKED');
      expect(a.gateResults[0]).toMatchObject({ gateId: 'g1-load-test-for-db-migration', status: 'UNKNOWN' });
      expect(a.blockingReasons[0]).toMatch(/Load test required/);
    });

    it('passing load-test evidence makes it eligible (Scenario 1 resolution)', () => {
      const a = assessRisk(
        input({
          changeProfile: {
            complexity: 'LOW',
            hasDbMigration: true,
            dbMigrationReversible: true,
            requiredQaSuites: ['regression'],
          },
          evidence: [...input().release.evidence, ev('LOAD_TEST', 'PASSED')],
        }),
      );
      expect(a.decision).toBe('ELIGIBLE');
    });

    it('a CRITICAL band blocks even when every gate passes', () => {
      const cfg = config();
      cfg.riskConfig.bands = { medium: 1, high: 2, critical: 3 };
      const a = assessRisk(input({}, cfg));
      expect(a.band).toBe('CRITICAL');
      expect(a.decision).toBe('BLOCKED');
      expect(a.blockingReasons).toContain('Risk score 3 is in the CRITICAL band.');
    });
  });

  it('band edges are inclusive at the lower threshold', () => {
    const bands = { medium: 30, high: 60, critical: 80 };
    expect(bandFor(29.9, bands)).toBe('LOW');
    expect(bandFor(30, bands)).toBe('MEDIUM');
    expect(bandFor(59.9, bands)).toBe('MEDIUM');
    expect(bandFor(60, bands)).toBe('HIGH');
    expect(bandFor(79.9, bands)).toBe('HIGH');
    expect(bandFor(80, bands)).toBe('CRITICAL');
  });

  it('every factor carries a plain-language explanation', () => {
    for (const f of assessRisk(input()).factors) expect(f.explanation.length).toBeGreaterThan(10);
  });
});
