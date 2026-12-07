import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import Textfield from '@atlaskit/textfield';
import { useState, type CSSProperties } from 'react';
import { call, type ErrorDetail, type MeView } from '../api';
import { ErrorState, Loading } from '../components/States';
import type { AuditRecord } from '../release-types';
import { card, muted, row, table, td, th } from '../styles';
import { useResource } from '../useResource';
import { ConfigurationAdmin } from './Admin';
import { DemoScenarios } from './DemoScenarios';
import { RolesAdmin } from './RolesAdmin';
import { UserName } from '../components/UserName';

interface Proposal {
  id: string;
  sourceIncidentId: string;
  gate: {
    id: string;
    name: string;
    when: { serviceIds?: string[]; tagsAny?: string[] };
    requiresAnyOf: string[];
    explanation: string;
  };
  rationale: string;
  status: string;
  createdAt: string;
  gateMissing?: boolean;
}

const tab = (active: boolean): CSSProperties => ({
  background: 'none',
  border: 'none',
  borderBottom: `3px solid ${active ? 'var(--ds-border-selected, #0C66E4)' : 'transparent'}`,
  color: active ? 'var(--ds-text-selected, #0C66E4)' : 'var(--ds-text-subtle, #44546F)',
  padding: '8px 4px',
  marginRight: 16,
  font: 'inherit',
  fontWeight: 600,
  cursor: 'pointer',
});

function Proposals() {
  const [list, reload] = useResource(() => call<Proposal[]>('policyProposal.list'));
  const [me] = useResource(() => call<MeView>('me.get'));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const decide = async (name: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const r = await call<{ status: string; activatedConfigVersion: number | null }>(name, payload);
    setBusy(false);
    if (r.ok) {
      setNotice(
        r.data.status === 'ACTIVATED'
          ? `Gate activated in configuration v${r.data.activatedConfigVersion}.`
          : 'Proposal rejected.',
      );
      setReason('');
      reload();
    } else setError(r.error);
  };
  return (
    <section style={{ display: 'grid', gap: 12 }} aria-labelledby="pp-h">
      <Heading size="medium" as="h2" id="pp-h">
        Policy proposals
      </Heading>
      <p style={muted}>
        Learned from published postmortems. Nothing changes until an administrator (who is also a Jira admin)
        activates a proposal. Activation creates a new, validated, audited configuration version.
      </p>
      {notice && (
        <SectionMessage appearance="success">
          <p>{notice}</p>
        </SectionMessage>
      )}
      {error && <ErrorState error={error} />}
      {list.status === 'loading' && <Loading label="Loading proposals…" />}
      {list.status === 'error' && <ErrorState error={list.error} onRetry={reload} />}
      {list.status === 'ready' && list.data.length === 0 && <p>No open proposals.</p>}
      {list.status === 'ready' &&
        list.data.map((p) => (
          <article key={p.id} style={{ ...card, display: 'grid', gap: 6 }}>
            <div style={row}>
              {p.gateMissing ? (
                <Lozenge appearance="removed">activated, but gate missing from configuration</Lozenge>
              ) : (
                <Lozenge appearance="new">proposed gate</Lozenge>
              )}
              <strong>{p.gate.name}</strong>
            </div>
            <div>{p.gate.explanation}</div>
            <div style={muted}>
              Applies to services {p.gate.when.serviceIds?.join(', ') ?? 'any'}
              {p.gate.when.tagsAny && ` with tags ${p.gate.when.tagsAny.join(', ')}`} · requires{' '}
              {p.gate.requiresAnyOf.join(' or ')} · mandatory · from incident {p.sourceIncidentId.slice(0, 8)}
            </div>
            <div style={row}>
              <Button
                appearance="primary"
                isDisabled={busy || me.status !== 'ready'}
                onClick={() =>
                  me.status === 'ready' &&
                  decide('policyProposal.activate', {
                    proposalId: p.id,
                    expectedConfigVersion: me.data.configVersion,
                  })
                }
              >
                {p.gateMissing ? 'Re-apply gate' : 'Activate gate'}
              </Button>
              <Textfield
                aria-label="Rejection reason"
                placeholder="Rejection reason (10+ characters)"
                value={reason}
                onChange={(e) => setReason(e.currentTarget.value)}
              />
              <Button
                isDisabled={busy || reason.trim().length < 10}
                onClick={() => decide('policyProposal.reject', { proposalId: p.id, reason })}
              >
                Reject
              </Button>
            </div>
          </article>
        ))}
    </section>
  );
}

function Audit() {
  const [list, reload] = useResource(() =>
    call<{ items: AuditRecord[]; cursor: string | null }>('audit.listGlobal', {}),
  );
  const [verifyFor, setVerifyFor] = useState('');
  const [result, setResult] = useState<{
    valid: boolean;
    checked: number;
    legacyRecords: number;
    breaks: { seq: number; reason: string }[];
  } | null>(null);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const verify = async (correlationId: string) => {
    setVerifyFor(correlationId);
    setError(null);
    const r = await call<typeof result & object>('audit.verifyChain', { correlationId });
    if (r.ok) setResult(r.data);
    else setError(r.error);
  };
  return (
    <section style={{ display: 'grid', gap: 12 }} aria-labelledby="au-h">
      <Heading size="medium" as="h2" id="au-h">
        Audit trail
      </Heading>
      <p style={muted}>
        An application-level, append-only audit log. Records are hash-chained per incident or release, so
        verification detects edited or deleted entries. This is tamper evidence inside the app, not a legal or
        regulatory immutability guarantee.
      </p>
      <div style={row}>
        <Textfield
          aria-label="Correlation id"
          placeholder="e.g. incident:<id> or release:<id>"
          value={verifyFor}
          onChange={(e) => setVerifyFor(e.currentTarget.value)}
        />
        <Button isDisabled={!verifyFor.trim()} onClick={() => verify(verifyFor.trim())}>
          Verify chain
        </Button>
        <Button appearance="subtle" onClick={reload}>
          Refresh
        </Button>
      </div>
      {error && <ErrorState error={error} />}
      {result && (
        <SectionMessage
          appearance={result.valid ? 'success' : 'error'}
          title={result.valid ? 'Chain intact' : 'Chain broken'}
        >
          <p>
            {result.checked} chained record(s) verified
            {result.legacyRecords > 0 && `, ${result.legacyRecords} legacy record(s) from before chaining`}.
          </p>
          {result.breaks.map((b) => (
            <p key={`${b.seq}-${b.reason}`}>
              #{b.seq}: {b.reason}
            </p>
          ))}
        </SectionMessage>
      )}
      {list.status === 'loading' && <Loading label="Loading audit records…" />}
      {list.status === 'error' && <ErrorState error={list.error} onRetry={reload} />}
      {list.status === 'ready' && (
        <table style={table} aria-label="Recent audit records">
          <thead>
            <tr>
              <th style={th} scope="col">
                When
              </th>
              <th style={th} scope="col">
                Action
              </th>
              <th style={th} scope="col">
                Actor
              </th>
              <th style={th} scope="col">
                Outcome
              </th>
              <th style={th} scope="col">
                Chain
              </th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.map((a) => (
              <tr key={a.id}>
                <td style={td}>
                  <span style={muted}>{new Date(a.at).toLocaleString()}</span>
                </td>
                <td style={td}>
                  <code>{a.action}</code>
                  {a.reasons.length > 0 && <div style={muted}>{a.reasons.join(' · ').slice(0, 160)}</div>}
                </td>
                <td style={td}>
                  {a.actor.accountId ? <UserName accountId={a.actor.accountId} /> : a.actor.type}
                </td>
                <td style={td}>
                  <Lozenge
                    appearance={
                      a.outcome === 'SUCCESS' ? 'success' : a.outcome === 'DENIED' ? 'removed' : 'moved'
                    }
                  >
                    {a.outcome}
                  </Lozenge>
                </td>
                <td style={td}>
                  <button
                    type="button"
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--ds-link, #0C66E4)',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                    onClick={() => verify(a.correlationId)}
                  >
                    {a.correlationId.slice(0, 24)}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function AdminApp() {
  const [section, setSection] = useState<'config' | 'roles' | 'demo' | 'proposals' | 'audit'>('config');
  return (
    <main style={{ padding: 24, maxWidth: 1100, display: 'grid', gap: 16 }}>
      <nav
        aria-label="Administration sections"
        style={{ borderBottom: '1px solid var(--ds-border, #DFE1E6)' }}
      >
        {(
          [
            ['config', 'Configuration'],
            ['roles', 'Roles'],
            ['demo', 'Demo scenarios'],
            ['proposals', 'Policy proposals'],
            ['audit', 'Audit trail'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            style={tab(section === key)}
            aria-current={section === key ? 'page' : undefined}
            onClick={() => setSection(key)}
          >
            {label}
          </button>
        ))}
      </nav>
      {section === 'config' && <ConfigurationAdmin />}
      {section === 'roles' && <RolesAdmin />}
      {section === 'demo' && <DemoScenarios />}
      {section === 'proposals' && <Proposals />}
      {section === 'audit' && <Audit />}
    </main>
  );
}
