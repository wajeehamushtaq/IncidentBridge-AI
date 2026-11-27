import api, { route } from '@forge/api';
import { Queue } from '@forge/events';
import type { EventEnvelope } from '../../platform/events/envelope';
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
