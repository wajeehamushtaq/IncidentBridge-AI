import type { ErrorCode } from '../../shared/result';
import { AppError } from '../../shared/result';
import { PERMISSIONS, type PermissionRule, type Predicate } from './permissions';
import type { ActorContext } from './roles';

export type Action = keyof typeof PERMISSIONS;

/** Facts about the target object that predicates need. Always loaded server-side from storage, never from the payload. */
export interface ResourceFacts {
  createdBy?: string;
  serviceIds?: readonly string[];
  serviceOwnerIds?: Readonly<Record<string, readonly string[]>>;
}

export type Decision =
  { allowed: true; reasons: [] } | { allowed: false; code: ErrorCode; reasons: string[] };

const deny = (code: ErrorCode, ...reasons: string[]): Decision => ({ allowed: false, code, reasons });

function checkPredicate(
  p: Predicate,
  actor: ActorContext,
  resource: ResourceFacts | undefined,
): string | undefined {
  switch (p) {
    case 'jiraAdmin':
      return actor.isJiraAdmin ? undefined : 'Requires Jira administrator permission.';
    case 'notCreator':
      if (!resource || resource.createdBy === undefined)
        return 'Cannot verify separation of duties: resource unknown.';
      return resource.createdBy === actor.accountId
        ? 'Separation of duties: you cannot approve your own request.'
        : undefined;
    case 'isServiceOwner': {
      const services = resource?.serviceIds ?? [];
      if (services.length === 0) return 'Cannot verify service ownership: no services on the resource.';
      const notOwned = services.filter(
        (s) => !(resource?.serviceOwnerIds?.[s] ?? []).includes(actor.accountId),
      );
      return notOwned.length > 0 ? `You are not a registered owner of: ${notOwned.join(', ')}.` : undefined;
    }
  }
}

/** Identity and role part of the decision (no object needed). */
function roleDecision(actor: ActorContext, action: Action): Decision | PermissionRule {
  if (!actor.accountId) return deny('UNAUTHENTICATED', 'No authenticated Atlassian account.');

  const rule: PermissionRule | undefined = (PERMISSIONS as Record<string, PermissionRule>)[action];
  if (!rule) return deny('FORBIDDEN', `Action '${action}' is not defined in the permission matrix.`);

  if (rule.roles !== 'ANY_AUTHENTICATED') {
    const bootstrapAdmin = actor.bootstrap && rule.allowJiraAdminBootstrap === true && actor.isJiraAdmin;
    const hasRole = rule.roles.some((r) => actor.roles.has(r));
    if (!hasRole && !bootstrapAdmin) {
      return deny('FORBIDDEN', `Requires one of the roles: ${rule.roles.join(', ')}.`);
    }
  }
  return rule;
}

export function authorize(actor: ActorContext, action: Action, resource?: ResourceFacts): Decision {
  const rule = roleDecision(actor, action);
  if ('allowed' in rule) return rule;

  const failures = (rule.predicates ?? [])
    .map((p) => checkPredicate(p, actor, resource))
    .filter((r): r is string => r !== undefined);
  if (failures.length > 0) return deny('FORBIDDEN', ...failures);

  return { allowed: true, reasons: [] };
}

/** Use-case helper: throws AppError(FORBIDDEN or UNAUTHENTICATED) when the action is denied. */
export function assertAuthorized(actor: ActorContext, action: Action, resource?: ResourceFacts): void {
  const d = authorize(actor, action, resource);
  if (!d.allowed) throw new AppError(d.code, `Not permitted: ${action}.`, d.reasons);
}

/**
 * Role-only pre-check, for commands that must load their target before the full check
 * (separation of duties, ownership). Call it BEFORE loading, so a caller without a suitable role
 * gets FORBIDDEN and cannot probe which ids exist. The full assertAuthorized still runs afterwards.
 */
export function assertMayAttempt(actor: ActorContext, action: Action): void {
  const d = roleDecision(actor, action);
  if ('allowed' in d && !d.allowed) throw new AppError(d.code, `Not permitted: ${action}.`, d.reasons);
}
