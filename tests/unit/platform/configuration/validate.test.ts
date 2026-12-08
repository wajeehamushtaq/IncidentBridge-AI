import { describe, expect, it } from 'vitest';
import { createDefaultConfiguration } from '../../../../src/platform/configuration/defaults';
import type { OrganizationConfiguration } from '../../../../src/platform/configuration/schema';
import { validateConfiguration } from '../../../../src/platform/configuration/validate';

const base = (): OrganizationConfiguration => {
  const c = createDefaultConfiguration({ adminAccountId: 'admin-1', organizationName: 'Acme' });
  c.teams = [
    { id: 'dev', name: 'Development', memberAccountIds: ['dev-1'] },
    { id: 'ops', name: 'Operations', memberAccountIds: [] },
  ];
  c.services = [
    {
      id: 'db',
      name: 'Database',
      tier: 1,
      customerFacing: false,
      ownerTeamId: 'ops',
      ownerAccountIds: [],
      dependsOn: [],
    },
    {
      id: 'api',
      name: 'API',
      tier: 1,
      customerFacing: true,
      ownerTeamId: 'dev',
      ownerAccountIds: ['dev-1'],
      dependsOn: ['db'],
    },
  ];
  c.jira = { projectKey: 'NEX', taskIssueTypeName: 'Task', linkTypeName: 'Relates', label: 'incidentbridge' };
  c.responsePolicies = [
    {
      id: 'major',
      when: { severities: ['P1'] },
      tasks: [
        { key: 'a', teamId: 'dev', title: 'Investigate', instructions: '', dependsOn: [] },
        { key: 'b', teamId: 'ops', title: 'Stabilise', instructions: '', dependsOn: ['a'] },
      ],
    },
  ];
  c.recoveryPolicies = [recoveryPolicy()];
  return c;
};

const recoveryPolicy = (
  o: Partial<OrganizationConfiguration['recoveryPolicies'][number]> = {},
): OrganizationConfiguration['recoveryPolicies'][number] => ({
  id: 'api-recovery',
  name: 'API recovery',
  serviceIds: ['api'],
  isDefault: false,
  conditions: [
    { metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 1, regressionThreshold: 5 },
    { metric: 'latency_p95_ms', operator: 'LT', threshold: 300 },
  ],
  healthyWindowMinutes: 5,
  minConsecutiveHealthy: 5,
  regressionConsecutive: 2,
  recoveryTimeoutMinutes: 30,
  postRestoreWatchMinutes: 30,
  maxSampleGapMinutes: 3,
  ...o,
});

const paths = (c: unknown) => validateConfiguration(c).errors.map((e) => e.path);

describe('configuration validation (docs/specifications/administration.md FR-H2)', () => {
  it('accepts the default configuration (bootstrap) with a warning about missing Jira mapping', () => {
    const r = validateConfiguration(
      createDefaultConfiguration({ adminAccountId: 'admin-1', organizationName: 'X' }),
    );
    expect(r.errors).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.warnings.map((w) => w.path)).toContain('jira');
  });

  it('accepts a complete configuration without warnings', () => {
    const r = validateConfiguration(base());
    expect(r).toMatchObject({ valid: true, errors: [], warnings: [] });
  });

  it('AC: risk weights must sum to 100', () => {
    const c = base();
    c.riskConfig.weights.business_timing = 0; // 95 total
    const r = validateConfiguration(c);
    expect(r.valid).toBe(false);
    expect(r.errors).toContainEqual({
      path: 'riskConfig.weights',
      message: 'Risk weights must sum to 100 (currently 95).',
    });
  });

  it('rejects unknown fields (strict schema: no smuggled roles or flags)', () => {
    const c = { ...base(), roles: ['ADMIN'] };
    expect(validateConfiguration(c).valid).toBe(false);
  });

  it('rejects structurally invalid input with a path', () => {
    const c = base() as unknown as { riskConfig: { unknownPenalty: number } };
    c.riskConfig.unknownPenalty = 0.2; // below 0.5: unknown must never look nearly risk-free
    expect(paths(c)).toContain('riskConfig.unknownPenalty');
  });

  it('requires at least one ADMIN', () => {
    const c = base();
    c.roleAssignments = [{ accountId: 'u1', roles: ['QA'] }];
    expect(paths(c)).toContain('roleAssignments');
  });

  it('rejects duplicate role assignments for the same account', () => {
    const c = base();
    c.roleAssignments.push({ accountId: 'admin-1', roles: ['QA'] });
    expect(paths(c)).toContain('roleAssignments[1].accountId');
  });

  it('rejects duplicate service and team ids', () => {
    const c = base();
    c.services.push({ ...c.services[0]! });
    c.teams.push({ ...c.teams[0]! });
    expect(paths(c)).toEqual(expect.arrayContaining(['services[2].id', 'teams[2].id']));
  });

  it('rejects services owned by unknown teams', () => {
    const c = base();
    c.services[0]!.ownerTeamId = 'ghost';
    expect(paths(c)).toContain('services[0].ownerTeamId');
  });

  it('rejects unknown and self dependencies', () => {
    const c = base();
    c.services[0]!.dependsOn = ['nope'];
    c.services[1]!.dependsOn = ['api'];
    expect(paths(c)).toEqual(expect.arrayContaining(['services[0].dependsOn', 'services[1].dependsOn']));
  });

  it('rejects dependency cycles', () => {
    const c = base();
    c.services[0]!.dependsOn = ['api']; // db -> api -> db
    const r = validateConfiguration(c);
    expect(r.errors.some((e) => e.path === 'services' && /cycle/.test(e.message))).toBe(true);
  });

  it('rejects band thresholds that are not strictly ascending', () => {
    const c = base();
    c.riskConfig.bands = { medium: 60, high: 60, critical: 80 };
    expect(paths(c)).toContain('riskConfig.bands');
  });

  it('rejects gates that reference unknown services and duplicate gate ids', () => {
    const c = base();
    c.riskConfig.gates[0]!.when.serviceIds = ['ghost'];
    c.riskConfig.gates.push({ ...c.riskConfig.gates[1]! });
    expect(paths(c)).toEqual(
      expect.arrayContaining([
        'riskConfig.gates[0].when.serviceIds',
        `riskConfig.gates[${c.riskConfig.gates.length - 1}].id`,
      ]),
    );
  });

  it('rejects team members or owners that are referenced but the default assignee is not a member', () => {
    const c = base();
    c.teams[0]!.defaultAssigneeAccountId = 'stranger';
    expect(paths(c)).toContain('teams[0].defaultAssigneeAccountId');
  });

  it('requires P1 to have mitigation approvers and recovery requirements', () => {
    const c = base();
    c.approvalPolicy.mitigation.P1 = [];
    c.recoveryRequirements.P1 = [];
    expect(paths(c)).toEqual(
      expect.arrayContaining(['approvalPolicy.mitigation.P1', 'recoveryRequirements.P1']),
    );
  });

  it('rejects freeze windows that end before they start', () => {
    const c = base();
    c.riskConfig.freezeWindows = [
      { name: 'Black Friday', start: '2026-11-27T00:00:00.000Z', end: '2026-11-26T00:00:00.000Z' },
    ];
    expect(paths(c)).toContain('riskConfig.freezeWindows[0]');
  });

  it('validates response policies: teams, task keys, dependencies and cycles', () => {
    const c = base();
    const p = c.responsePolicies[0]!;
    p.tasks[0]!.teamId = 'ghost';
    p.tasks.push({ key: 'b', teamId: 'dev', title: 'Dup key', instructions: '', dependsOn: [] });
    p.tasks[1]!.dependsOn = ['missing'];
    expect(paths(c)).toEqual(
      expect.arrayContaining([
        'responsePolicies[0].tasks[0].teamId',
        'responsePolicies[0].tasks[2].key',
        'responsePolicies[0].tasks[1].dependsOn',
      ]),
    );
    const cyc = base();
    cyc.responsePolicies[0]!.tasks[0]!.dependsOn = ['b'];
    expect(validateConfiguration(cyc).errors.some((e) => /cycle/.test(e.message))).toBe(true);
  });

  it('warns when Jira is mapped but no response policies exist; validates executor team', () => {
    const c = base();
    c.responsePolicies = [];
    c.mitigationExecutorTeamId = 'ghost';
    const r = validateConfiguration(c);
    expect(r.warnings.map((w) => w.path)).toContain('responsePolicies');
    expect(r.errors.map((e) => e.path)).toContain('mitigationExecutorTeamId');
  });

  it('rejects duplicate tags', () => {
    const c = base();
    c.tags = ['db-connection', 'db-connection'];
    expect(paths(c)).toContain('tags');
  });

  describe('recovery policies (Recovery Verification Engine)', () => {
    it('warns when monitoring is required but no recovery policy exists', () => {
      const c = base();
      c.recoveryPolicies = [];
      expect(validateConfiguration(c).warnings.map((w) => w.path)).toContain('recoveryPolicies');
    });

    it('rejects unknown services, double coverage and a second default', () => {
      const c = base();
      c.recoveryPolicies = [
        recoveryPolicy({ serviceIds: ['api', 'ghost'] }),
        recoveryPolicy({ id: 'other', serviceIds: ['api'] }),
        recoveryPolicy({ id: 'd1', serviceIds: [], isDefault: true }),
        recoveryPolicy({ id: 'd2', serviceIds: [], isDefault: true }),
      ];
      const r = validateConfiguration(c);
      expect(r.valid).toBe(false);
      expect(r.errors.map((e) => e.message)).toEqual(
        expect.arrayContaining([
          'Unknown services: ghost.',
          "Service 'api' is already covered by recovery policy 'api-recovery'.",
          'At most one recovery policy can be the default.',
        ]),
      );
    });

    it('rejects a regression threshold that is not worse than the healthy threshold', () => {
      const c = base();
      c.recoveryPolicies = [
        recoveryPolicy({
          conditions: [
            { metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 5, regressionThreshold: 1 },
            { metric: 'availability_pct', operator: 'GTE', threshold: 99, regressionThreshold: 99.9 },
          ],
        }),
      ];
      expect(paths(c)).toEqual([
        'recoveryPolicies[0].conditions[0].regressionThreshold',
        'recoveryPolicies[0].conditions[1].regressionThreshold',
      ]);
    });

    it('rejects duplicate metrics, a timeout not longer than the window, and a policy that covers nothing', () => {
      const c = base();
      c.recoveryPolicies = [
        recoveryPolicy({
          conditions: [
            { metric: 'cpu_pct', operator: 'LT', threshold: 80 },
            { metric: 'cpu_pct', operator: 'LT', threshold: 70 },
          ],
          healthyWindowMinutes: 30,
          recoveryTimeoutMinutes: 30,
        }),
        recoveryPolicy({ id: 'empty', serviceIds: [] }),
      ];
      expect(paths(c)).toEqual(
        expect.arrayContaining([
          'recoveryPolicies[0].conditions[1].metric',
          'recoveryPolicies[0].recoveryTimeoutMinutes',
          'recoveryPolicies[1].serviceIds',
        ]),
      );
    });

    it('rejects out-of-range values structurally (unknown metric, zero samples)', () => {
      const c = base() as unknown as { recoveryPolicies: Record<string, unknown>[] };
      c.recoveryPolicies[0] = { ...c.recoveryPolicies[0], minConsecutiveHealthy: 0 };
      expect(validateConfiguration(c).valid).toBe(false);
      const d = base() as unknown as { recoveryPolicies: { conditions: Record<string, unknown>[] }[] };
      d.recoveryPolicies[0]!.conditions[0] = { metric: 'mood', operator: 'LT', threshold: 1 };
      expect(validateConfiguration(d).valid).toBe(false);
    });
  });
});
