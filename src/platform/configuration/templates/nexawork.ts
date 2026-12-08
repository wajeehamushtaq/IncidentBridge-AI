/**
 * NexaWork: a fictional demo organization (docs/specifications/demo-environment.md). All data is synthetic.
 * This is an editable *template* loaded into the admin draft. It is not activated automatically and contains
 * no real people: role assignments start with the installing admin only.
 */
import { createDefaultConfiguration } from '../defaults';
import type { OrganizationConfiguration } from '../schema';

export function createNexaWorkTemplate(input: { adminAccountId: string }): OrganizationConfiguration {
  const base = createDefaultConfiguration({
    adminAccountId: input.adminAccountId,
    organizationName: 'NexaWork (demo)',
    demoMode: true,
  });
  const team = (id: string, name: string) => ({ id, name, memberAccountIds: [] as string[] });
  return {
    ...base,
    teams: [
      team('development', 'Development'),
      team('qa', 'QA'),
      team('devops', 'DevOps'),
      team('release-management', 'Release Management'),
      team('operations', 'Operations'),
      team('product', 'Product'),
      team('crm', 'CRM'),
      team('engineering-management', 'Engineering Management'),
    ],
    services: [
      {
        id: 'database-infrastructure',
        name: 'Database Infrastructure',
        tier: 1,
        customerFacing: false,
        ownerTeamId: 'operations',
        ownerAccountIds: [],
        dependsOn: [],
      },
      {
        id: 'auth-service',
        name: 'Authentication Service',
        tier: 1,
        customerFacing: true,
        ownerTeamId: 'development',
        ownerAccountIds: [],
        dependsOn: ['database-infrastructure'],
      },
      {
        id: 'booking-api',
        name: 'Booking API',
        tier: 1,
        customerFacing: true,
        ownerTeamId: 'development',
        ownerAccountIds: [],
        dependsOn: ['auth-service', 'database-infrastructure'],
      },
      {
        id: 'notification-service',
        name: 'Notification Service',
        tier: 2,
        customerFacing: false,
        ownerTeamId: 'devops',
        ownerAccountIds: [],
        dependsOn: ['booking-api'],
      },
      {
        id: 'customer-portal',
        name: 'Customer Portal',
        tier: 1,
        customerFacing: true,
        ownerTeamId: 'development',
        ownerAccountIds: [],
        dependsOn: ['booking-api', 'auth-service', 'payment-api'],
      },
      {
        id: 'payment-api',
        name: 'Payment API',
        tier: 1,
        customerFacing: true,
        ownerTeamId: 'development',
        ownerAccountIds: [],
        dependsOn: ['payment-provider', 'database-infrastructure'],
      },
      {
        // Third-party dependency: IncidentBridge cannot deploy or roll it back; it can only observe and work around it.
        id: 'payment-provider',
        name: 'Payment Provider (external vendor)',
        kind: 'EXTERNAL',
        tier: 1,
        customerFacing: false,
        ownerTeamId: 'operations',
        ownerAccountIds: [],
        dependsOn: [],
      },
    ],
    jira: { projectKey: 'NEX', taskIssueTypeName: 'Task', linkTypeName: 'Relates', label: 'incidentbridge' },
    mitigationExecutorTeamId: 'devops',
    recoveryPolicies: [
      {
        id: 'booking-api-recovery',
        name: 'Booking API recovery',
        serviceIds: ['booking-api'],
        isDefault: false,
        conditions: [
          { metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 1, regressionThreshold: 5 },
          { metric: 'latency_p95_ms', operator: 'LT', threshold: 300, regressionThreshold: 800 },
          { metric: 'synthetic_check_pass_pct', operator: 'GTE', threshold: 100 },
        ],
        healthyWindowMinutes: 5,
        minConsecutiveHealthy: 5,
        regressionConsecutive: 2,
        recoveryTimeoutMinutes: 30,
        postRestoreWatchMinutes: 30,
        maxSampleGapMinutes: 3,
      },
      {
        id: 'standard-recovery',
        name: 'Standard recovery (all other services)',
        serviceIds: [],
        isDefault: true,
        conditions: [
          { metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 2, regressionThreshold: 8 },
          { metric: 'latency_p95_ms', operator: 'LT', threshold: 500, regressionThreshold: 1500 },
          { metric: 'availability_pct', operator: 'GTE', threshold: 99.5 },
          { metric: 'queue_lag_seconds', operator: 'LT', threshold: 30 },
        ],
        healthyWindowMinutes: 3,
        minConsecutiveHealthy: 3,
        regressionConsecutive: 2,
        recoveryTimeoutMinutes: 30,
        postRestoreWatchMinutes: 30,
        maxSampleGapMinutes: 3,
      },
    ],
    responsePolicies: [
      {
        id: 'major-incident',
        when: { severities: ['P1', 'P2'] },
        tasks: [
          {
            key: 'investigate',
            teamId: 'development',
            title: '[{severity}] Investigate {incident}',
            instructions:
              'Analyse ranked evidence and suspected causes in IncidentBridge. Confirm or reject hypotheses.',
            dependsOn: [],
          },
          {
            key: 'stabilise',
            teamId: 'operations',
            title: '[{severity}] Monitor and stabilise {services}',
            instructions: 'Watch service health and report healthy/unhealthy signals.',
            dependsOn: [],
          },
          {
            key: 'regression',
            teamId: 'qa',
            title: '[{severity}] Prepare regression verification for {services}',
            instructions: 'Prepare and run the regression suite once a mitigation is executed.',
            dependsOn: ['investigate'],
          },
          {
            key: 'customer-comms',
            teamId: 'crm',
            title: '[{severity}] Customer communication for {incident}',
            instructions: 'Draft and publish customer-facing status updates.',
            dependsOn: [],
          },
        ],
      },
      {
        id: 'deployment-related',
        when: { classifications: ['DEPLOYMENT_CORRELATED'] },
        tasks: [
          {
            key: 'rollback-readiness',
            teamId: 'devops',
            title: 'Prepare rollback plan for {services}',
            instructions:
              'A recent deployment is a suspected (not confirmed) cause. Prepare rollback options.',
            dependsOn: [],
          },
        ],
      },
    ],
  };
}
