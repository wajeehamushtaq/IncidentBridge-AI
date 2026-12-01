import api, { route } from '@forge/api';
import { Queue } from '@forge/events';
import type { EventEnvelope } from '../../platform/events/envelope';
import type { JiraIssueLookup } from '../../modules/release/application/ports';
import type { LinkedJiraIssue } from '../../modules/release/domain/types';
import type { EventPublisher, PlatformIdentity } from '../../shared/ports';
import { AppError } from '../../shared/result';

export const DOMAIN_EVENTS_QUEUE = 'domain-events';
const MAX_EVENTS_PER_PUSH = 50; // platform limit (docs/architecture/platform-verification.md P6)

export class ForgeQueuePublisher implements EventPublisher {
  private readonly queue = new Queue({ key: DOMAIN_EVENTS_QUEUE });

  async publish(events: EventEnvelope[]): Promise<void> {
    for (let i = 0; i < events.length; i += MAX_EVENTS_PER_PUSH) {
      const batch = events.slice(i, i + MAX_EVENTS_PER_PUSH);
      await this.queue.push(batch.map((e) => ({ body: e as unknown as Record<string, unknown> })));
    }
  }
}

/**
 * Asks Jira whether the *current invocation user* has ADMINISTER permission.
 * asUser() always acts as the user in the invocation context, so a forged accountId cannot change the answer.
 */
export class JiraPlatformIdentity implements PlatformIdentity {
  private cache = new Map<string, boolean>();

  async isJiraAdmin(accountId: string): Promise<boolean> {
    const cached = this.cache.get(accountId);
    if (cached !== undefined) return cached;
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new AppError('DEPENDENCY_UNAVAILABLE', `Could not verify Jira permissions (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { permissions?: { ADMINISTER?: { havePermission?: boolean } } };
    const isAdmin = body.permissions?.ADMINISTER?.havePermission === true;
    this.cache.set(accountId, isAdmin);
    return isAdmin;
  }
}

/** Reads issues **as the current user**. 403 and 404 both mean "not visible to you". */
export class ForgeJiraIssueLookup implements JiraIssueLookup {
  async lookup(keys: string[]): Promise<{ found: LinkedJiraIssue[]; missing: string[] }> {
    const results = await Promise.all(
      keys.map(async (key) => {
        const res = await api
          .asUser()
          .requestJira(route`/rest/api/3/issue/${key}?fields=summary,status`, {
            headers: { Accept: 'application/json' },
          });
        if (res.status === 404 || res.status === 403 || res.status === 401) return { key, issue: null };
        if (!res.ok) throw new AppError('DEPENDENCY_UNAVAILABLE', `Jira lookup failed (HTTP ${res.status}).`);
        const body = (await res.json()) as {
          key: string;
          fields?: { summary?: string; status?: { name?: string } };
        };
        return {
          key,
          issue: {
            key: body.key,
            summary: body.fields?.summary ?? '',
            status: body.fields?.status?.name ?? 'Unknown',
          },
        };
      }),
    );
    return {
      found: results.flatMap((r) => (r.issue ? [r.issue] : [])),
      missing: results.filter((r) => !r.issue).map((r) => r.key),
    };
  }
}
