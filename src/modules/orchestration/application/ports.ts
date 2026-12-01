import type { JiraStatusCategory } from '../domain/tasks';

/** Jira operations used by the orchestrator. They run **as the app**, so team tasks don't depend on the triggering user. */
export interface JiraTaskGateway {
  /** Finds an issue previously created with this idempotency label (crash recovery). */
  findByLabel(label: string): Promise<string | null>;
  createIssue(input: {
    projectKey: string;
    issueTypeName: string;
    summary: string;
    description: string;
    labels: string[];
    assigneeAccountId: string | null;
  }): Promise<{ key: string }>;
  /** Status categories of existing issues. Keys that are missing (deleted or not visible) are absent from the map. */
  getStatuses(keys: string[]): Promise<Map<string, JiraStatusCategory>>;
  linkIssues(outwardKey: string, inwardKey: string, linkTypeName: string): Promise<void>;
}

/** Thrown by gateways for retryable failures (429 / 5xx). Other failures are permanent for this attempt. */
export class TransientJiraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientJiraError';
  }
}
