/** Forge adapter for the orchestrator's Jira operations (runs asApp; scopes read:jira-work + write:jira-work). */
import api, { route } from '@forge/api';
import { TransientJiraError, type JiraTaskGateway } from '../../modules/orchestration/application/ports';
import type { JiraStatusCategory } from '../../modules/orchestration/domain/tasks';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function fail(res: { status: number; text(): Promise<string> }, what: string): Promise<never> {
  const body = (await res.text()).slice(0, 300);
  if (res.status === 429 || res.status >= 500)
    throw new TransientJiraError(`${what}: Jira HTTP ${res.status}`);
  throw new Error(`${what}: Jira HTTP ${res.status} ${body}`);
}

/** Plain text to Atlassian Document Format (text nodes only, so no markup is injected). */
const adf = (text: string) => ({
  type: 'doc',
  version: 1,
  content: text
    .split('\n')
    .map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
});

export class ForgeJiraTaskGateway implements JiraTaskGateway {
  async findByLabel(label: string): Promise<string | null> {
    if (!/^[a-z0-9-]{1,64}$/.test(label)) throw new Error('Unsafe label');
    const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ jql: `labels = "${label}"`, fields: ['key'], maxResults: 1 }),
    });
    if (!res.ok) return fail(res, 'search by label');
    const body = (await res.json()) as { issues?: { key: string }[] };
    return body.issues?.[0]?.key ?? null;
  }

  async createIssue(input: Parameters<JiraTaskGateway['createIssue']>[0]): Promise<{ key: string }> {
    const fields: Record<string, unknown> = {
      project: { key: input.projectKey },
      issuetype: { name: input.issueTypeName },
      summary: input.summary.slice(0, 250),
      description: adf(input.description),
      labels: input.labels,
    };
    if (input.assigneeAccountId) fields.assignee = { accountId: input.assigneeAccountId };
    const res = await api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ fields }),
    });
    if (!res.ok) return fail(res, 'create issue');
    const body = (await res.json()) as { key: string };
    return { key: body.key };
  }

  async getStatuses(keys: string[]): Promise<Map<string, JiraStatusCategory>> {
    const safe = keys.filter((k) => /^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/.test(k));
    if (safe.length === 0) return new Map();
    const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        jql: `key in (${safe.join(',')})`,
        fields: ['status'],
        maxResults: safe.length,
      }),
    });
    if (!res.ok) return fail(res, 'status sync');
    const body = (await res.json()) as {
      issues?: { key: string; fields?: { status?: { statusCategory?: { key?: string } } } }[];
    };
    const out = new Map<string, JiraStatusCategory>();
    for (const i of body.issues ?? []) {
      const k = i.fields?.status?.statusCategory?.key;
      out.set(i.key, k === 'done' ? 'done' : k === 'indeterminate' ? 'indeterminate' : 'new');
    }
    return out;
  }

  async linkIssues(outwardKey: string, inwardKey: string, linkTypeName: string): Promise<void> {
    const res = await api.asApp().requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        type: { name: linkTypeName },
        outwardIssue: { key: outwardKey },
        inwardIssue: { key: inwardKey },
      }),
    });
    if (!res.ok) await fail(res, 'link issues');
  }
}
