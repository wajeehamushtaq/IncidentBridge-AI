import type { OrganizationConfiguration } from './schema';

/**
 * Safe starting configuration for a fresh install. It contains no organization-specific services or teams.
 * The installing Jira admin becomes the first ADMIN. The defaults follow docs/specifications/release-guard.md.
 */
export function createDefaultConfiguration(input: {
  adminAccountId: string;
  organizationName: string;
  demoMode?: boolean;
}): OrganizationConfiguration {
  return {
    schemaVersion: 1,
    organization: { name: input.organizationName, timezone: 'UTC', demoMode: input.demoMode ?? false },
    services: [],
    teams: [],
    roleAssignments: [{ accountId: input.adminAccountId, roles: ['ADMIN'] }],
    jira: null,
    riskConfig: {
      weights: {
        change_complexity: 15,
        qa_coverage: 20,
        historical_recurrence: 20,
        db_migration: 15,
        dependency_impact: 10,
        rollback_readiness: 15,
        business_timing: 5,
      },
      unknownPenalty: 0.7,
      bands: { medium: 30, high: 60, critical: 80 },
      freezeWindows: [],
      gates: [
        {
          id: 'g1-load-test-for-db-migration',
          name: 'Load test required for database migrations',
          mandatory: true,
          when: { hasDbMigration: true },
          requiresAnyOf: ['LOAD_TEST'],
          explanation: 'Releases that change the database must show passing load-test evidence.',
        },
        {
          id: 'g2-recurrence-prevention',
          name: 'Known recurrence must be addressed',
          mandatory: true,
          when: { recurrenceAtLeast: 1 },
          requiresAnyOf: ['PREVENTION_DONE', 'RISK_ACCEPTANCE'],
          explanation:
            'A release touching a service with past related incidents needs completed prevention actions or an explicit risk acceptance.',
        },
        {
          id: 'g3-rollback-plan',
          name: 'Rollback plan present',
          mandatory: true,
          when: { always: true },
          requiresAnyOf: ['ROLLBACK_PLAN'],
          explanation: 'Every production release needs a documented rollback plan.',
        },
      ],
    },
    approvalPolicy: {
      release: {
        LOW: ['RELEASE_MANAGER'],
        MEDIUM: ['RELEASE_MANAGER'],
        HIGH: ['RELEASE_MANAGER', 'ENG_MANAGER'],
        CRITICAL: ['RELEASE_MANAGER', 'ENG_MANAGER'],
      },
      mitigation: {
        P1: ['RELEASE_MANAGER', 'INCIDENT_COMMANDER'],
        P2: ['INCIDENT_COMMANDER'],
        P3: ['INCIDENT_COMMANDER'],
        P4: ['INCIDENT_COMMANDER'],
      },
      approvalTtlMinutes: 60,
    },
    recoveryRequirements: {
      P1: ['MITIGATION_EXECUTED', 'MONITORING_HEALTHY', 'QA_REGRESSION_PASSED', 'SERVICE_OWNER_CONFIRMED'],
      P2: ['MITIGATION_EXECUTED', 'MONITORING_HEALTHY', 'SERVICE_OWNER_CONFIRMED'],
      P3: ['MONITORING_HEALTHY'],
      P4: ['MONITORING_HEALTHY'],
    },
    recoveryPolicies: [],
    postmortemRequiredFor: ['P1', 'P2'],
    severityRules: [
      { when: { signals: ['error_rate', 'availability'], maxTier: 1, customerFacing: true }, severity: 'P1' },
      { when: { maxTier: 1 }, severity: 'P2' },
      { when: { signals: ['infra'] }, severity: 'P2' },
    ],
    defaultSeverity: 'P3',
    responsePolicies: [],
    mitigationExecutorTeamId: null,
    windows: { dedupMinutes: 60, correlationMinutes: 120, monitoringMinutes: 60 },
    tags: ['db-connection', 'config-change', 'capacity', 'third-party', 'deployment'],
  };
}
