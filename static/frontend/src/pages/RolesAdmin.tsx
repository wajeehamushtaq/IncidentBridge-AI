import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import Textfield from '@atlaskit/textfield';
import { requestJira } from '@forge/bridge';
import { useEffect, useState, type FormEvent } from 'react';
import { call, type ErrorDetail } from '../api';
import { ErrorState, Loading } from '../components/States';
import { UserName } from '../components/UserName';
import { card, muted, row } from '../styles';
import { useResource } from '../useResource';

interface RolesView {
  version: number;
  assignments: { accountId: string; roles: string[] }[];
  roles: string[];
}

export const ROLE_HELP: Record<string, string> = {
  ADMIN: 'Configuration, roles, policy proposals',
  INCIDENT_COMMANDER: 'Leads incidents, confirms restoration',
  RELEASE_MANAGER: 'Creates and approves releases',
  ENG_MANAGER: 'Approves high-risk releases, accepts risk',
  QA: 'Submits QA evidence and recovery checks',
  DEVOPS: 'Executes mitigations',
  DEVELOPER: 'Creates releases, proposes mitigations',
  OPS: 'Declares incidents',
  CRM: 'Customer communication',
  PRODUCT: 'Product impact',
  VIEWER: 'Read-only access',
};

interface JiraUser {
  accountId: string;
  displayName: string;
  accountType: string;
}

/** Role assignment without editing JSON. Saving activates a new, validated, audited configuration version. */
export function RolesAdmin() {
  const [state, reload] = useResource(() => call<RolesView>('config.getRoles'));
  const [rows, setRows] = useState<{ accountId: string; roles: string[] }[]>([]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<JiraUser[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (state.status === 'ready') setRows(state.data.assignments.map((a) => ({ ...a, roles: [...a.roles] })));
  }, [state]);

  if (state.status === 'loading') return <Loading label="Loading roles…" />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />;
  const { roles, version } = state.data;
  const dirty = JSON.stringify(rows) !== JSON.stringify(state.data.assignments);

  const toggle = (accountId: string, role: string) =>
    setRows((rs) =>
      rs.map((r) =>
        r.accountId !== accountId
          ? r
          : { ...r, roles: r.roles.includes(role) ? r.roles.filter((x) => x !== role) : [...r.roles, role] },
      ),
    );

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setError(null);
    try {
      const res = await requestJira(
        `/rest/api/3/user/search?maxResults=10&query=${encodeURIComponent(query.trim())}`,
        { headers: { Accept: 'application/json' } },
      );
      const users = res.ok ? ((await res.json()) as JiraUser[]) : [];
      setFound(users.filter((u) => u.accountType === 'atlassian'));
    } catch {
      setFound([]);
    }
  };

  const add = (accountId: string) => {
    if (!rows.some((r) => r.accountId === accountId))
      setRows((rs) => [...rs, { accountId, roles: ['VIEWER'] }]);
    setFound(null);
    setQuery('');
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const r = await call<{ version: number }>('config.setRoles', {
      assignments: rows,
      expectedVersion: version,
    });
    setBusy(false);
    if (r.ok) {
      setNotice(`Saved. Roles are active in configuration v${r.data.version}.`);
      reload();
    } else setError(r.error);
  };

  return (
    <section style={{ display: 'grid', gap: 12 }} aria-labelledby="roles-h">
      <Heading size="medium" as="h2" id="roles-h">
        Roles
      </Heading>
      <p style={muted}>
        Roles decide who may do what. Saving creates a new configuration version (validated and audited). Each
        required approval must come from a different person, and nobody approves their own request.
      </p>
      {notice && (
        <SectionMessage appearance="success">
          <p>{notice}</p>
        </SectionMessage>
      )}
      {error && <ErrorState error={error} />}

      <form onSubmit={search} style={{ ...card, display: 'grid', gap: 8 }} aria-label="Add a person">
        <label htmlFor="user-q">Add a person (search Jira users by name)</label>
        <div style={row}>
          <Textfield id="user-q" value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
          <Button type="submit" isDisabled={query.trim().length < 2}>
            Search
          </Button>
        </div>
        {found && found.length === 0 && <p style={muted}>No matching people.</p>}
        {found && found.length > 0 && (
          <ul style={{ margin: 0 }}>
            {found.map((u) => (
              <li key={u.accountId} style={row}>
                {u.displayName}
                <Button
                  appearance="subtle"
                  isDisabled={rows.some((r) => r.accountId === u.accountId)}
                  onClick={() => add(u.accountId)}
                >
                  {rows.some((r) => r.accountId === u.accountId) ? 'Already listed' : 'Add'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </form>

      {rows.map((r) => (
        <fieldset key={r.accountId} style={{ ...card, display: 'grid', gap: 6 }}>
          <legend>
            <strong>
              <UserName accountId={r.accountId} />
            </strong>
            {r.roles.length === 0 && <span style={muted}> (no roles: removed when saved)</span>}
          </legend>
          <div style={{ ...row, gap: 16 }}>
            {roles.map((role) => (
              <label key={role} style={row} title={ROLE_HELP[role]}>
                <input
                  type="checkbox"
                  checked={r.roles.includes(role)}
                  onChange={() => toggle(r.accountId, role)}
                />
                {role}
              </label>
            ))}
          </div>
        </fieldset>
      ))}

      <div style={row}>
        <Button appearance="primary" isDisabled={busy || !dirty} onClick={save}>
          {busy ? 'Saving…' : 'Save roles'}
        </Button>
        {dirty && (
          <Button appearance="subtle" isDisabled={busy} onClick={reload}>
            Discard changes
          </Button>
        )}
        <span style={muted}>Active configuration v{version}</span>
      </div>
    </section>
  );
}
