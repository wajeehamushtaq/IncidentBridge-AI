/**
 * Permission matrix (docs/specifications/administration.md, contracts/api/resolvers.md).
 * Default deny: any action missing from this table is refused.
 * Policies can add more required approver roles; this table is the floor, not the ceiling.
 */
import { RESPONDER_ROLES, ROLES, type Role } from './roles';

export type Predicate = 'notCreator' | 'isServiceOwner' | 'jiraAdmin';

export interface PermissionRule {
  roles: readonly Role[] | 'ANY_AUTHENTICATED';
  predicates?: readonly Predicate[];
  /** While no configuration exists, a Jira admin is treated as ADMIN for this action. */
  allowJiraAdminBootstrap?: boolean;
}

const ALL: readonly Role[] = ROLES;

export const PERMISSIONS = {
  'me.get': { roles: 'ANY_AUTHENTICATED' },
  'dashboard.get': { roles: ALL },

  // Release
  'release.list': { roles: ALL },
  'release.get': { roles: ALL },
  'release.create': { roles: ['RELEASE_MANAGER', 'DEVELOPER'] },
  'release.addEvidence': { roles: ['DEVELOPER', 'QA', 'RELEASE_MANAGER', 'DEVOPS', 'ENG_MANAGER'] },
  'release.submitForAssessment': { roles: ['RELEASE_MANAGER', 'DEVELOPER'] },
  'release.approve': { roles: ['RELEASE_MANAGER', 'ENG_MANAGER', 'QA'], predicates: ['notCreator'] },
  'release.reject': { roles: ['RELEASE_MANAGER', 'ENG_MANAGER'] },
  'release.cancel': { roles: ['RELEASE_MANAGER', 'DEVELOPER'] },

  // Incident
  'incident.list': { roles: ALL },
  'incident.get': { roles: ALL },
  'incident.declare': { roles: RESPONDER_ROLES },
  'incident.triage': { roles: ['INCIDENT_COMMANDER', 'OPS'] },
  'incident.startInvestigation': { roles: ['INCIDENT_COMMANDER', 'OPS'] },
  'incident.dismiss': { roles: ['INCIDENT_COMMANDER'] },
  'incident.skipMitigation': { roles: ['INCIDENT_COMMANDER'] },
  'incident.syncTasks': { roles: RESPONDER_ROLES },
  'incident.addEvidence': { roles: RESPONDER_ROLES },
  'incident.confirmCause': { roles: ['INCIDENT_COMMANDER', 'DEVELOPER', 'DEVOPS'] },
  'incident.rejectCause': { roles: ['INCIDENT_COMMANDER', 'DEVELOPER', 'DEVOPS'] },
  'incident.reopen': { roles: ['INCIDENT_COMMANDER'] },
  'incident.close': { roles: ['INCIDENT_COMMANDER'] },
  /** Demo reset: closes simulated scenario incidents only (demo mode, guarded in IncidentService). */
  'incident.archiveSimulated': { roles: ['ADMIN'] },

  // Mitigation
  'mitigation.propose': { roles: ['DEVOPS', 'DEVELOPER', 'INCIDENT_COMMANDER'] },
  'mitigation.approve': {
    roles: ['RELEASE_MANAGER', 'INCIDENT_COMMANDER', 'ENG_MANAGER'],
    predicates: ['notCreator'],
  },
  'mitigation.reject': { roles: ['RELEASE_MANAGER', 'INCIDENT_COMMANDER', 'ENG_MANAGER'] },
  'mitigation.cancel': { roles: ['DEVOPS', 'DEVELOPER', 'INCIDENT_COMMANDER'] },
  'mitigation.startExecution': { roles: ['DEVOPS', 'DEVELOPER'] },
  'mitigation.recordExecution': { roles: ['DEVOPS', 'DEVELOPER'] },

  // Recovery
  'recovery.get': { roles: ALL },
  'recovery.submitEvidence': { roles: RESPONDER_ROLES },
  'recovery.confirmOwnerCheck': { roles: RESPONDER_ROLES, predicates: ['isServiceOwner'] },
  'recovery.confirmRestoration': { roles: ['INCIDENT_COMMANDER'] },
  /** Pull samples from the configured monitoring provider (simulated in demo mode). Evaluation stays policy-driven. */
  'recovery.collectTelemetry': { roles: RESPONDER_ROLES },
  'context.get': { roles: ALL },

  // Learning
  'postmortem.edit': { roles: ['INCIDENT_COMMANDER', 'ENG_MANAGER'] },
  'postmortem.publish': { roles: ['INCIDENT_COMMANDER', 'ENG_MANAGER'] },
  'policyProposal.list': { roles: ['ADMIN'] },
  'policyProposal.reject': { roles: ['ADMIN'] },
  'policyProposal.activate': { roles: ['ADMIN'], predicates: ['jiraAdmin', 'notCreator'] },

  // Audit and operations
  'audit.listForTarget': { roles: ALL },
  'audit.listGlobal': { roles: ['ADMIN'] },
  'ops.failedEvents': { roles: ['ADMIN'] },
  'ops.selfTest': { roles: ['ADMIN'], allowJiraAdminBootstrap: true },

  // Configuration
  'config.read': { roles: ['ADMIN'], allowJiraAdminBootstrap: true },
  'config.saveDraft': { roles: ['ADMIN'], allowJiraAdminBootstrap: true },
  'config.validate': { roles: ['ADMIN'], allowJiraAdminBootstrap: true },
  'config.activate': { roles: ['ADMIN'], predicates: ['jiraAdmin'], allowJiraAdminBootstrap: true },

  // Demo (also requires demoMode, which the demo service checks)
  'demo.seed': { roles: ['ADMIN'], allowJiraAdminBootstrap: true },
  'demo.reset': { roles: ['ADMIN'] },
} as const satisfies Record<string, PermissionRule>;
