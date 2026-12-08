/** Teamwork Graph response parsing (pure, unit-tested). Untrusted titles are sanitized; only https URLs are kept. */
import { sanitizeText } from '../../../shared/text';
import type { TeamworkGraphResult } from './ports';

type Edges<T> = { edges?: { node?: T | null }[] } | null | undefined;
export interface LinkedWorkData {
  pullRequests?: Edges<{ id?: string; title?: string; url?: string }>;
  deployments?: Edges<{ id?: string; displayName?: string; url?: string }>;
}

const httpsUrl = (u: unknown) =>
  typeof u === 'string' && /^https:\/\/[^\s]{1,490}$/.test(u) ? u : undefined;
/** Pure response parsing (unit-tested): drops malformed nodes, sanitizes untrusted titles, keeps https URLs only. */
export function parseLinkedWork(
  issueKey: string,
  data: LinkedWorkData | undefined,
): TeamworkGraphResult['results'][number] {
  const nodes = <T>(e: Edges<T>) => (e?.edges ?? []).map((x) => x.node).filter((n): n is T => !!n);
  return {
    issueKey,
    pullRequests: nodes(data?.pullRequests)
      .filter((n) => typeof n.id === 'string')
      .map((n) => ({
        id: String(n.id).slice(0, 200),
        title: sanitizeText(n.title ?? 'Pull request', 200),
        ...(httpsUrl(n.url) ? { url: httpsUrl(n.url) as string } : {}),
      })),
    deployments: nodes(data?.deployments)
      .filter((n) => typeof n.id === 'string')
      .map((n) => ({
        id: String(n.id).slice(0, 200),
        name: sanitizeText(n.displayName ?? 'Deployment', 200),
        ...(httpsUrl(n.url) ? { url: httpsUrl(n.url) as string } : {}),
      })),
  };
}
