/** Domain-event side effects (queue consumer). Each handler is idempotent: safe under at-least-once delivery. */
import type { EventEnvelope } from '../../../platform/events/envelope';
import type { OrchestrationService } from './orchestration-service';

export function createDomainEventHandler(deps: {
  orchestration: Pick<OrchestrationService, 'createJiraIssues'>;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}) {
  return async (event: EventEnvelope): Promise<void> => {
    switch (event.type) {
      case 'ResponseTasksPlanned': {
        const { taskIds } = event.payload as { taskIds: string[] };
        const r = await deps.orchestration.createJiraIssues(taskIds); // throws TransientJiraError, so the queue retries
        deps.log?.('jira tasks processed', {
          eventId: event.eventId,
          outcome: `${r.created.length} created, ${r.adopted.length} adopted, ${r.failed.length} failed`,
        });
        return;
      }
      default:
        // Other events need no side effects yet: the audit record and the outbox were written by the command.
        return;
    }
  };
}
