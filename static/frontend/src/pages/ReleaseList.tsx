import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import { useState } from 'react';
import { call } from '../api';
import { BandBadge, StatusBadge } from '../components/Badges';
import { ErrorState, Loading } from '../components/States';
import type { FormOptions, ReleaseSummary } from '../release-types';
import { linkButton, muted, row, select, table, td, th } from '../styles';
import { useResource } from '../useResource';

const STATUSES = [
  '',
  'DRAFT',
  'BLOCKED',
  'AWAITING_APPROVAL',
  'APPROVED',
  'DEPLOYING',
  'MONITORING',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
];

export function ReleaseList({ onOpen, onCreate }: { onOpen: (id: string) => void; onCreate: () => void }) {
  const [status, setStatus] = useState('');
  const [options] = useResource(() => call<FormOptions>('release.formOptions'));
  const [list, reload] = useResource(() =>
    call<{ items: ReleaseSummary[]; cursor: string | null }>(
      'release.list',
      status ? { status, limit: 50 } : { limit: 50 },
    ),
  );

  const canCreate = options.status === 'ready' && options.data.configured && options.data.canCreate;

  return (
    <section aria-labelledby="releases-h" style={{ display: 'grid', gap: 16 }}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="medium" as="h2" id="releases-h">
          Releases
        </Heading>
        <div style={row}>
          <label htmlFor="status-filter" style={muted}>
            Status
          </label>
          <select
            id="status-filter"
            style={select}
            value={status}
            onChange={(e) => {
              setStatus(e.currentTarget.value);
              setTimeout(reload, 0);
            }}
          >
            {STATUSES.map((s) => (
              <option key={s || 'all'} value={s}>
                {s ? s.replace(/_/g, ' ') : 'All'}
              </option>
            ))}
          </select>
          <Button onClick={reload}>Refresh</Button>
          {canCreate && (
            <Button appearance="primary" onClick={onCreate}>
              New release
            </Button>
          )}
        </div>
      </div>

      {options.status === 'ready' && !options.data.configured && (
        <SectionMessage appearance="warning" title="Not configured">
          <p>
            An administrator must activate a configuration (services, policies) before releases can be
            created.
          </p>
        </SectionMessage>
      )}

      {list.status === 'loading' && <Loading label="Loading releases…" />}
      {options.status === 'ready' && options.data.configured && !options.data.canCreate && (
        <SectionMessage appearance="information" title="Read-only access to releases">
          <p>
            Creating and assessing releases requires the DEVELOPER or RELEASE_MANAGER role. Ask an
            IncidentBridge administrator to add one of these roles to your account.
          </p>
        </SectionMessage>
      )}
      {list.status === 'error' && <ErrorState error={list.error} onRetry={reload} />}
      {list.status === 'ready' && list.data.items.length === 0 && (
        <SectionMessage appearance="information" title="No releases yet">
          <p>
            {status
              ? 'No releases match this filter.'
              : canCreate
                ? 'Register a release candidate to assess its risk before deployment.'
                : 'No release candidates have been registered yet.'}
          </p>
        </SectionMessage>
      )}
      {list.status === 'ready' && list.data.items.length > 0 && (
        <>
          <p style={muted}>
            The list can lag a few seconds behind recent changes. Open a release for its current state.
          </p>
          <table style={table}>
            <thead>
              <tr>
                <th style={th} scope="col">
                  Release
                </th>
                <th style={th} scope="col">
                  Status
                </th>
                <th style={th} scope="col">
                  Risk
                </th>
                <th style={th} scope="col">
                  Services
                </th>
                <th style={th} scope="col">
                  Updated
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((r) => (
                <tr key={r.id}>
                  <td style={td}>
                    <button type="button" style={linkButton} onClick={() => onOpen(r.id)}>
                      {r.name}
                    </button>
                  </td>
                  <td style={td}>
                    <StatusBadge status={r.status} />
                  </td>
                  <td style={td}>
                    <BandBadge band={r.band} /> {r.score !== null && <span style={muted}>{r.score}</span>}
                  </td>
                  <td style={td}>{r.serviceIds.join(', ')}</td>
                  <td style={td}>
                    <span style={muted}>{new Date(r.updatedAt).toLocaleString()}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
