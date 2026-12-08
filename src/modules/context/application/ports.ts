/**
 * Atlassian Teamwork Graph port (Preview API, read as the current user). The Forge adapter lives in
 * src/integrations/forge/teamwork-graph.ts; tests use a fake. An empty answer is reported as EMPTY (unknown),
 * never as "no related work".
 */
import type { ContextInput, SourceStatus } from '../domain/graph';

export interface TeamworkGraphResult {
  status: SourceStatus;
  detail: string;
  results: ContextInput['teamworkGraph'];
}

export interface TeamworkGraphGateway {
  /** Pull requests and deployments linked to these Jira issues, as visible to the current user. */
  linkedWork(issueKeys: string[]): Promise<TeamworkGraphResult>;
}
