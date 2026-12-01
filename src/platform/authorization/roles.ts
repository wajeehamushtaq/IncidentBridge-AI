export const ROLES = [
  'ADMIN',
  'INCIDENT_COMMANDER',
  'RELEASE_MANAGER',
  'ENG_MANAGER',
  'QA',
  'DEVOPS',
  'DEVELOPER',
  'OPS',
  'CRM',
  'PRODUCT',
  'VIEWER',
] as const;
export type Role = (typeof ROLES)[number];

/**
 * Server-side identity of the caller.
 * - accountId always comes from the Forge invocation context (never from a payload).
 * - roles come from the active configuration.
 * - isJiraAdmin comes from the Jira permissions API.
 */
export interface ActorContext {
  accountId: string;
  roles: ReadonlySet<Role>;
  teamIds: readonly string[];
  isJiraAdmin: boolean;
  /** True while no configuration has been activated yet (first install). */
  bootstrap: boolean;
}

/** Every role except VIEWER can act as a responder. */
export const RESPONDER_ROLES: readonly Role[] = ROLES.filter((r) => r !== 'VIEWER');

/** Identity used for HMAC-authenticated simulator/monitoring ingestion. It holds no roles: ingestion is authorized by signature. */
export const SIMULATOR_ACTOR: ActorContext = {
  accountId: 'system:simulator',
  roles: new Set(),
  teamIds: [],
  isJiraAdmin: false,
  bootstrap: false,
};
