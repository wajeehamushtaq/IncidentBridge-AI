/** In-memory stand-in for @forge/bridge. Resolver calls are routed to per-test handlers. */
import { vi } from 'vitest';

type Handler = (payload: Record<string, unknown>) => unknown;
export const handlers = new Map<string, Handler>();
export const calls: { name: string; payload: Record<string, unknown> }[] = [];
export const users = new Map<string, string>();
export const rovoState = { enabled: true };

export const ok = <T>(data: T) => ({ ok: true as const, data });

export const bridge = {
  invoke: vi.fn(async (name: string, payload: Record<string, unknown> = {}) => {
    calls.push({ name, payload });
    const h = handlers.get(name);
    if (!h) return { ok: false, error: { code: 'NOT_FOUND', message: `No test handler for ${name}` } };
    return h(payload);
  }),
  requestJira: vi.fn(async (path: string) => {
    if (path.includes('/user/search')) {
      const q = (new URL(path, 'https://x').searchParams.get('query') ?? '').toLowerCase();
      const list = [...users]
        .filter(([, name]) => name.toLowerCase().includes(q))
        .map(([accountId, displayName]) => ({ accountId, displayName, accountType: 'atlassian' }));
      return { ok: true, json: async () => list };
    }
    const ids = [...new URL(path, 'https://x').searchParams.getAll('accountId')];
    const values = ids
      .filter((id) => users.has(id))
      .map((id) => ({ accountId: id, displayName: users.get(id) }));
    return { ok: true, json: async () => ({ values }) };
  }),
  rovo: {
    isEnabled: vi.fn(async () => rovoState.enabled),
    open: vi.fn(async () => undefined),
  },
  view: {
    theme: { enable: vi.fn(async () => undefined) },
    getContext: vi.fn(async () => ({ moduleKey: 'incidentbridge-home' })),
  },
};

export function resetBridge() {
  handlers.clear();
  calls.length = 0;
  users.clear();
  rovoState.enabled = true;
  bridge.invoke.mockClear();
  bridge.requestJira.mockClear();
  bridge.rovo.open.mockClear();
}
