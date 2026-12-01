import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { view } from '@forge/bridge';
import { useEffect, useState } from 'react';
import { call, type ErrorDetail } from '../api';
import type { Blocker, ResponseTask } from '../incident-types';
import { card, muted, row, table, td, th } from '../styles';
import { useResource } from '../useResource';
import { ErrorState, Loading } from './States';

const STATUS: Record<ResponseTask['status'], 'default' | 'inprogress' | 'success' | 'removed' | 'moved'> = {
  PENDING_CREATE: 'moved',
  OPEN: 'default',
  IN_PROGRESS: 'inprogress',
  DONE: 'success',
  ORPHANED: 'removed',
  FAILED: 'removed',
};

export function ResponseTasks({
  incidentId,
  version,
  canSync,
}: {
  incidentId: string;
  version: number;
  canSync: boolean;
}) {
  const [state, reload] = useResource(() =>
    call<{ tasks: ResponseTask[]; blockers: Blocker[] }>('incident.tasks', { incidentId }),
  );
  const [siteUrl, setSiteUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [data, setData] = useState<{ tasks: ResponseTask[]; blockers: Blocker[] } | null>(null);

  useEffect(reload, [version, reload]);
  useEffect(() => {
    if (state.status === 'ready') setData(state.data);
  }, [state]);
  useEffect(() => {
    view
      .getContext()
      .then((c) => setSiteUrl((c as { siteUrl?: string }).siteUrl ?? null))
      .catch(() => setSiteUrl(null));
  }, []);

  const sync = async () => {
    setBusy(true);
    setError(null);
    const r = await call<{ tasks: ResponseTask[]; blockers: Blocker[] }>('incident.syncTasks', {
      incidentId,
    });
    setBusy(false);
    if (r.ok) setData(r.data);
    else setError(r.error);
  };

  const blockersByTask = new Map((data?.blockers ?? []).map((b) => [b.taskId, b]));
  const crossTeam = (data?.blockers ?? []).filter((b) => b.blockedBy.some((x) => x.crossTeam));

  return (
    <section style={card} aria-labelledby="tasks-h">
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="small" as="h3" id="tasks-h">
          Team responsibilities (Jira)
        </Heading>
        {canSync && (
          <Button isDisabled={busy} onClick={sync}>
            {busy ? 'Syncing…' : 'Sync with Jira'}
          </Button>
        )}
      </div>
      {error && <ErrorState error={error} />}
      {state.status === 'loading' && !data && <Loading label="Loading tasks…" />}
      {state.status === 'error' && !data && <ErrorState error={state.error} onRetry={reload} />}
      {data && data.tasks.length === 0 && (
        <p style={muted}>
          No team tasks yet. Tasks are created from response policies once the incident is triaged.
        </p>
      )}
      {crossTeam.length > 0 && (
        <SectionMessage appearance="warning" title={`${crossTeam.length} cross-team blocker(s)`}>
          <ul>
            {crossTeam.map((b) => (
              <li key={b.taskId}>
                <strong>{b.teamId}</strong> is waiting on{' '}
                {b.blockedBy
                  .map((x) => `${x.teamId}${x.jiraIssueKey ? ` (${x.jiraIssueKey})` : ''}`)
                  .join(', ')}
              </li>
            ))}
          </ul>
        </SectionMessage>
      )}
      {data && data.tasks.length > 0 && (
        <table style={table} aria-label="Response tasks">
          <thead>
            <tr>
              <th style={th} scope="col">
                Team
              </th>
              <th style={th} scope="col">
                Task
              </th>
              <th style={th} scope="col">
                Jira
              </th>
              <th style={th} scope="col">
                Status
              </th>
            </tr>
          </thead>
          <tbody>
            {data.tasks.map((t) => {
              const b = blockersByTask.get(t.id);
              return (
                <tr key={t.id}>
                  <td style={td}>{t.teamId}</td>
                  <td style={td}>
                    {t.title}
                    {t.origin.kind === 'MITIGATION' && (
                      <>
                        {' '}
                        <Lozenge appearance="new">mitigation</Lozenge>
                      </>
                    )}
                    {b && <div style={muted}>Blocked by {b.blockedBy.map((x) => x.teamId).join(', ')}</div>}
                    {t.lastError && t.status === 'PENDING_CREATE' && (
                      <div style={muted}>Not created yet: {t.lastError}</div>
                    )}
                  </td>
                  <td style={td}>
                    {t.jiraIssueKey ? (
                      siteUrl ? (
                        <a
                          href={`${siteUrl}/browse/${t.jiraIssueKey}`}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
                          {t.jiraIssueKey}
                        </a>
                      ) : (
                        t.jiraIssueKey
                      )
                    ) : (
                      <span style={muted}>pending</span>
                    )}
                  </td>
                  <td style={td}>
                    <Lozenge appearance={STATUS[t.status]}>{t.status.replace('_', ' ')}</Lozenge>
                    {t.acknowledgedAt && <div style={muted}>acknowledged</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p style={muted}>
        Jira is the source of truth for assignee and status. Use "Sync with Jira" to refresh; it also runs
        automatically every few minutes.
      </p>
    </section>
  );
}
