import { requestJira } from '@forge/bridge';
import { useEffect, useState } from 'react';

/**
 * Display names for Atlassian account ids.
 * Fetched from Jira as the signed-in user (scope read:jira-user), so Jira's profile-visibility rules apply.
 * Display only: the backend never relies on names. Unknown or hidden users fall back to a shortened id.
 */
const cache = new Map<string, string>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id);

async function flush() {
  timer = undefined;
  const ids = [...pending].slice(0, 50);
  ids.forEach((id) => pending.delete(id));
  if (pending.size > 0) timer = setTimeout(flush, 0);
  if (ids.length === 0) return;
  try {
    const qs = ids.map((id) => `accountId=${encodeURIComponent(id)}`).join('&');
    const res = await requestJira(`/rest/api/3/user/bulk?maxResults=50&${qs}`, {
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const body = (await res.json()) as { values?: { accountId: string; displayName?: string }[] };
      for (const u of body.values ?? []) if (u.displayName) cache.set(u.accountId, u.displayName);
    }
  } catch {
    // Names are cosmetic: keep the id fallback.
  }
  for (const id of ids) if (!cache.has(id)) cache.set(id, shortId(id));
  listeners.forEach((l) => l());
}

function request(id: string) {
  if (cache.has(id) || pending.has(id) || !ACCOUNT_ID.test(id)) return;
  pending.add(id);
  timer ??= setTimeout(flush, 0);
}

/** Map of id -> display name (or shortened id while loading / if hidden). */
export function useUserNames(ids: readonly (string | null | undefined)[]): (id: string) => string {
  const [, setTick] = useState(0);
  const key = ids.filter(Boolean).join(',');
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    listeners.add(l);
    key.split(',').filter(Boolean).forEach(request);
    return () => {
      listeners.delete(l);
    };
  }, [key]);
  return (id) => cache.get(id) ?? shortId(id);
}

/** Test hook: forget cached names. */
export function resetUserNames() {
  cache.clear();
  pending.clear();
}

export function UserName({ accountId }: { accountId: string }) {
  const name = useUserNames([accountId]);
  return <span title={accountId}>{name(accountId)}</span>;
}
