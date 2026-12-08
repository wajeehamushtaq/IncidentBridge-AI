/**
 * Atlassian Teamwork Graph adapter (Preview API, docs/architecture/platform-verification.md P15-P17).
 * - Always `asUser()`: results respect the current user's permissions. Forge apps cannot query it as the app.
 * - Curated queries `jiraWorkItemLinkedExternalPullRequests` / `jiraWorkItemLinkedExternalDeployments`, which take a
 *   Jira issue ARI (ari:cloud:jira:{cloudId}:issue/{issueId}); page size is capped at 25 by the API.
 * - Data exists only if a development tool connector ingested it. Empty is reported as EMPTY (unknown).
 * - Per-user cache (5 min) in KVS. Errors degrade to UNAVAILABLE; they never fail the context graph.
 * Status: implemented, NOT yet verified on the dev site (needs the read:graph:* scopes and a site with linked data).
 */
import api, { route } from '@forge/api';
import type { TeamworkGraphGateway, TeamworkGraphResult } from '../../modules/context/application/ports';
import { parseLinkedWork, type LinkedWorkData } from '../../modules/context/application/teamwork-graph-parse';
import type { KeyValueStore } from '../../shared/ports';
import { sanitizeText } from '../../shared/text';

const CACHE_TTL_SECONDS = 300;
const TIMEOUT_MS = 8000;

export const LINKED_WORK_QUERY = `query incidentbridge_linkedWork($id: ID!) {
  pullRequests: jiraWorkItemLinkedExternalPullRequests(id: $id, first: 10) {
    edges { node { ... on ExternalPullRequest { id title url } } }
  }
  deployments: jiraWorkItemLinkedExternalDeployments(id: $id, first: 10) {
    edges { node { ... on ExternalDeployment { id displayName url } } }
  }
}`;

const withTimeout = <T>(p: Promise<T>) =>
  Promise.race([
    p,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Teamwork Graph timed out.')), TIMEOUT_MS)),
  ]);

export class ForgeTeamworkGraphGateway implements TeamworkGraphGateway {
  constructor(
    private readonly cloudId: string,
    private readonly accountId: string,
    private readonly kv: KeyValueStore,
  ) {}

  async linkedWork(issueKeys: string[]): Promise<TeamworkGraphResult> {
    const results: TeamworkGraphResult['results'][number][] = [];
    const problems: string[] = [];
    for (const key of issueKeys) {
      const cacheKey = `twg:${this.accountId}:${key}`;
      const cached = await this.kv.get<TeamworkGraphResult['results'][number]>(cacheKey);
      if (cached) {
        results.push(cached);
        continue;
      }
      try {
        const issue = await withTimeout(
          api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`, {
            headers: { Accept: 'application/json' },
          }),
        );
        if (!issue.ok) {
          problems.push(`${key}: not visible to you in Jira (HTTP ${issue.status}).`);
          continue;
        }
        const { id } = (await issue.json()) as { id?: string };
        if (!id || !/^\d+$/.test(id)) {
          problems.push(`${key}: issue id missing.`);
          continue;
        }
        const res = await withTimeout(
          api
            .asUser()
            .requestTeamworkGraph(LINKED_WORK_QUERY, { id: `ari:cloud:jira:${this.cloudId}:issue/${id}` }),
        );
        const body = (await res.json()) as { data?: LinkedWorkData; errors?: { message?: string }[] };
        if (!res.ok || body.errors?.length) {
          problems.push(`${key}: ${sanitizeText(body.errors?.[0]?.message ?? `HTTP ${res.status}`, 160)}`);
          continue;
        }
        const parsed = parseLinkedWork(key, body.data);
        await this.kv.set(cacheKey, parsed, { ttlSeconds: CACHE_TTL_SECONDS });
        results.push(parsed);
      } catch (err) {
        problems.push(`${key}: ${err instanceof Error ? err.message.slice(0, 160) : 'request failed'}`);
      }
    }
    const linked = results.reduce((n, r) => n + r.pullRequests.length + r.deployments.length, 0);
    if (results.length === 0) {
      return { status: 'UNAVAILABLE', detail: problems.join(' ') || 'No response.', results };
    }
    return {
      status: linked > 0 ? 'AVAILABLE' : 'EMPTY',
      detail:
        linked > 0
          ? `${linked} linked pull request(s)/deployment(s) for ${results.length} Jira issue(s), as visible to you.${problems.length ? ` Partial: ${problems.join(' ')}` : ''}`
          : `No pull requests or deployments are linked to ${results.length} Jira issue(s) in Teamwork Graph (a development-tool connector must ingest them). Unknown, not "none".`,
      results,
    };
  }
}
