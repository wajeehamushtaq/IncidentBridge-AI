import type { PlatformIdentity } from '../../shared/ports';
import { AppError } from '../../shared/result';
import type { ActiveConfiguration } from '../configuration/configuration-service';
import type { ActorContext, Role } from './roles';

/**
 * Builds the server-side ActorContext.
 * `accountId` must come from the Forge invocation context.
 * Roles come only from the active configuration, and Jira admin status only from Jira.
 */
export async function resolveActor(
  accountId: string | undefined,
  config: { getActive(): Promise<ActiveConfiguration | undefined> },
  identity: PlatformIdentity,
): Promise<ActorContext> {
  if (!accountId) throw new AppError('UNAUTHENTICATED', 'No authenticated Atlassian account.');
  const [active, isJiraAdmin] = await Promise.all([config.getActive(), identity.isJiraAdmin(accountId)]);
  const roles = new Set<Role>(
    active?.config.roleAssignments.find((r) => r.accountId === accountId)?.roles ?? [],
  );
  const teamIds = (active?.config.teams ?? [])
    .filter((t) => t.memberAccountIds.includes(accountId))
    .map((t) => t.id);
  return { accountId, roles, teamIds, isJiraAdmin, bootstrap: active === undefined };
}
