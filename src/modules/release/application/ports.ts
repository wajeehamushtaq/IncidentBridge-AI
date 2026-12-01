import type { LinkedJiraIssue } from '../domain/types';
import type { HistoryContext } from '../../risk/domain/risk-engine';

/**
 * Looks up Jira issues **as the current user**. Issues the user cannot see are reported as missing,
 * so a release cannot be linked to an issue its creator has no access to (release-guard.md, security).
 */
export interface JiraIssueLookup {
  lookup(keys: string[]): Promise<{ found: LinkedJiraIssue[]; missing: string[] }>;
}

/** Past incidents and prevention actions per service. Written by IncidentMemory (Phase 5) and the demo seed. */
export interface ReliabilityHistory {
  forServices(serviceIds: string[]): Promise<HistoryContext>;
}
