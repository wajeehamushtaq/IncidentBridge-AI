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
        dependsOn: ['booking-api', 'auth-service'],
      },
    ],
    jira: { projectKey: 'NEX', taskIssueTypeName: 'Task', linkTypeName: 'Relates', label: 'incidentbridge' },
  };
}
