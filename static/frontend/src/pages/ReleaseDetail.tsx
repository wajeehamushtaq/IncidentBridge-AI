import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import Textfield from '@atlaskit/textfield';
import { useEffect, useState, type FormEvent } from 'react';
import { call, type ErrorDetail } from '../api';
import { BandBadge, GateBadge, StatusBadge } from '../components/Badges';
import { AskCommander } from '../components/AskCommander';
import { ErrorState, Loading } from '../components/States';
import {
  EVIDENCE_KINDS,
  FACTOR_LABELS,
  type AuditRecord,
  type ReleaseView,
  type RiskAssessment,
} from '../release-types';
import { card, grid2, linkButton, muted, row, select, table, td, th } from '../styles';
import type { DeploymentRecord } from '../incident-types';
import { useResource } from '../useResource';
import { UserName } from '../components/UserName';

const yesNo = (v: boolean | null) => (v === null ? 'Not declared' : v ? 'Yes' : 'No');

function RiskPanel({ a, stale }: { a: RiskAssessment; stale: boolean }) {
  return (
    <section style={{ ...card, display: 'grid', gap: 12 }} aria-labelledby="risk-h">
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="small" as="h3" id="risk-h">
          Risk assessment
        </Heading>
        <span style={muted}>
          Policy v{a.configVersion} · {new Date(a.computedAt).toLocaleString()}
        </span>
      </div>
      <div style={row}>
        <span style={{ fontSize: 32, fontWeight: 700 }} aria-label={`Risk score ${a.score} out of 100`}>
          {a.score}
        </span>
        <span style={muted}>/ 100</span>
        <BandBadge band={a.band} />
        <Lozenge appearance={a.decision === 'ELIGIBLE' ? 'success' : 'removed'} isBold>
          {a.decision}
        </Lozenge>
      </div>
      {stale && (
        <SectionMessage appearance="warning" title="Assessment out of date">
          <p>Inputs changed since this assessment. It must be re-assessed before approval.</p>
        </SectionMessage>
      )}
      {a.blockingReasons.length > 0 && (
        <SectionMessage appearance="error" title="Why this release is blocked">
          <ul>
            {a.blockingReasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p style={muted}>Mandatory policy gates override the numeric score.</p>
        </SectionMessage>
      )}
      {a.historicalWarnings.length > 0 && (
        <SectionMessage appearance="warning" title="Related past incidents">
          <ul>
            {a.historicalWarnings.map((w) => (
              <li key={w.incidentId}>
                <strong>{w.incidentId}</strong> {w.title} ({new Date(w.occurredAt).toLocaleDateString()}):{' '}
                {w.reason}
              </li>
            ))}
          </ul>
        </SectionMessage>
      )}

      <table style={table} aria-label="Risk factor breakdown">
        <thead>
          <tr>
            <th style={th} scope="col">
              Factor
            </th>
            <th style={th} scope="col">
              Weight
            </th>
            <th style={th} scope="col">
              Status
            </th>
            <th style={th} scope="col">
              Contribution
            </th>
            <th style={th} scope="col">
              Explanation
            </th>
          </tr>
        </thead>
        <tbody>
          {a.factors.map((f) => (
            <tr key={f.key}>
              <td style={td}>{FACTOR_LABELS[f.key] ?? f.key}</td>
              <td style={td}>{f.weight}</td>
              <td style={td}>
                <Lozenge appearance={f.status === 'KNOWN' ? 'default' : 'moved'}>{f.status}</Lozenge>
              </td>
              <td style={td}>{f.contribution}</td>
              <td style={td}>
                {f.explanation}
                {f.evidenceRefs.length > 0 && <div style={muted}>Evidence: {f.evidenceRefs.join(', ')}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Heading size="xsmall" as="h4">
        Release gates
      </Heading>
      <ul style={{ display: 'grid', gap: 8, paddingLeft: 0, listStyle: 'none' }}>
        {a.gateResults.map((g) => (
          <li key={g.gateId} style={row}>
            <GateBadge status={g.status} />
            <strong>{g.name}</strong>
            {g.mandatory && <span style={muted}>(mandatory)</span>}
            <span>{g.reason}</span>
          </li>
        ))}
      </ul>

      {a.missingEvidence.length > 0 && (
        <>
          <Heading size="xsmall" as="h4">
            Missing evidence: what would resolve it
          </Heading>
          <ul>
            {a.missingEvidence.map((m) => (
              <li key={`${m.factor}-${m.ref}`}>
                <strong>{FACTOR_LABELS[m.ref] ?? m.ref}</strong>: {m.resolution}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function EvidenceForm({ view, onDone }: { view: ReleaseView; onDone: (v: ReleaseView) => void }) {
  const [kind, setKind] = useState<string>('QA_RESULT');
  const [outcome, setOutcome] = useState('PASSED');
  const [suiteId, setSuiteId] = useState('');
  const [summary, setSummary] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const evidence: Record<string, string> = { kind, outcome, summary };
    if (suiteId.trim()) evidence.suiteId = suiteId.trim().toLowerCase();
    if (url.trim()) evidence.url = url.trim();
    const r = await call<ReleaseView>('release.addEvidence', {
      releaseId: view.release.id,
      expectedVersion: view.release.version,
      evidence,
    });
    setBusy(false);
    if (r.ok) {
      setSummary('');
      setSuiteId('');
      setUrl('');
      onDone(r.data);
    } else setError(r.error);
  };

  return (
    <form onSubmit={submit} style={{ ...card, display: 'grid', gap: 8 }} aria-labelledby="ev-h">
      <Heading size="xsmall" as="h4" id="ev-h">
        Add evidence
      </Heading>
      {error && <ErrorState error={error} />}
      <div style={row}>
        <label style={row}>
          Kind
          <select style={select} value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
            {EVIDENCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {k.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </label>
        <label style={row}>
          Outcome
          <select style={select} value={outcome} onChange={(e) => setOutcome(e.currentTarget.value)}>
            <option value="PASSED">Passed / accepted</option>
            <option value="FAILED">Failed</option>
            <option value="INFO">Information only (e.g. untested plan)</option>
          </select>
        </label>
        {kind === 'QA_RESULT' && (
          <label style={row}>
            Suite
            <Textfield
              value={suiteId}
              onChange={(e) => setSuiteId(e.currentTarget.value)}
              placeholder="regression"
            />
          </label>
        )}
      </div>
      <label htmlFor="ev-summary">Summary *</label>
      <TextArea
        id="ev-summary"
        value={summary}
        onChange={(e) => setSummary(e.currentTarget.value)}
        maxLength={2000}
      />
      <label htmlFor="ev-url">Link (https, optional)</label>
      <Textfield id="ev-url" value={url} onChange={(e) => setUrl(e.currentTarget.value)} />
      <p style={muted}>
        Secrets such as tokens and passwords are redacted automatically. Risk acceptance can only be recorded
        by an engineering manager.
      </p>
      <div>
        <Button type="submit" isDisabled={busy || !summary.trim()}>
          {busy ? 'Adding…' : 'Add evidence'}
        </Button>
      </div>
    </form>
  );
}

function Timeline({ releaseId, version }: { releaseId: string; version: number }) {
  const [items, reload] = useResource(() => call<AuditRecord[]>('release.timeline', { releaseId }));
  useEffect(reload, [version, reload]);
  if (items.status === 'loading') return <Loading label="Loading audit timeline…" />;
  if (items.status === 'error') return <ErrorState error={items.error} onRetry={reload} />;
  if (items.data.length === 0)
    return <p style={muted}>No audit records yet. They can take a few seconds to appear.</p>;
  return (
    <ol style={{ display: 'grid', gap: 6, paddingLeft: 16 }}>
      {items.data.map((a) => (
        <li key={a.id}>
          <Lozenge
            appearance={a.outcome === 'SUCCESS' ? 'success' : a.outcome === 'DENIED' ? 'removed' : 'moved'}
          >
            {a.outcome}
          </Lozenge>{' '}
          <code>{a.action}</code> <span style={muted}>{new Date(a.at).toLocaleString()}</span>
          {a.reasons.length > 0 && <div style={muted}>{a.reasons.join(' · ')}</div>}
        </li>
      ))}
    </ol>
  );
}

function Deployments({ releaseId, version }: { releaseId: string; version: number }) {
  const [items, reload] = useResource(() => call<DeploymentRecord[]>('release.deployments', { releaseId }));
  useEffect(reload, [version, reload]);
  return (
    <section style={card} aria-labelledby="dep-h">
      <Heading size="small" as="h3" id="dep-h">
        Deployment timeline
      </Heading>
      {items.status === 'loading' && <Loading label="Loading deployments…" />}
      {items.status === 'error' && <ErrorState error={items.error} onRetry={reload} />}
      {items.status === 'ready' && items.data.length === 0 && (
        <p style={muted}>No deployments recorded for this release.</p>
      )}
      {items.status === 'ready' && items.data.length > 0 && (
        <ul>
          {items.data.map((d) => (
            <li key={d.deploymentId}>
              <strong>{d.version}</strong> on {d.serviceId}: {d.phase}
              {d.startedAt && ` · started ${new Date(d.startedAt).toLocaleString()}`}
              {d.completedAt && ` · completed ${new Date(d.completedAt).toLocaleString()}`}{' '}
              {d.unapproved && <Lozenge appearance="removed">deployed without approval</Lozenge>}{' '}
              <Lozenge>simulated source</Lozenge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ReleaseDetail({ releaseId, onBack }: { releaseId: string; onBack: () => void }) {
  const [state, reload] = useResource(() => call<ReleaseView>('release.get', { releaseId }));
  const [view, setView] = useState<ReleaseView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (state.status === 'ready') setView(state.data);
  }, [state]);

  if (state.status === 'loading' && !view) return <Loading label="Loading release…" />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />;
  if (!view) return <Loading label="Loading release…" />;

  const r = view.release;
  const can = (a: ReleaseView['allowedActions'][number]) => view.allowedActions.includes(a);

  const run = async (name: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    const res = await call<ReleaseView>(name, { releaseId: r.id, expectedVersion: r.version, ...extra });
    setBusy(false);
    if (res.ok) {
      setView(res.data);
      setReason('');
    } else {
      setError(res.error);
      if (res.error.code === 'CONFLICT') reload();
    }
  };

  return (
    <article style={{ display: 'grid', gap: 16 }} aria-labelledby="rel-h">
      <button type="button" style={linkButton} onClick={onBack}>
        ← All releases
      </button>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <div style={row}>
          <Heading size="medium" as="h2" id="rel-h">
            {r.name}
          </Heading>
          <StatusBadge status={r.status} />
        </div>
        <span style={muted}>
          v{r.version} · created {new Date(r.createdAt).toLocaleString()}
        </span>
      </div>
      <AskCommander
        label="Ask Reliability Commander"
        prompt={`Explain the risk of release ${r.id}: why it has this decision, unmet gates, unknowns, missing evidence and who must act.`}
      />
      {error && <ErrorState error={error} />}

      <div style={grid2}>
        <section style={card} aria-labelledby="sum-h">
          <Heading size="small" as="h3" id="sum-h">
            Summary
          </Heading>
          {r.description && <p style={{ whiteSpace: 'pre-wrap' }}>{r.description}</p>}
          <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 12px' }}>
            <dt style={muted}>Services</dt>
            <dd>{r.serviceIds.map((s) => view.serviceNames[s] ?? s).join(', ')}</dd>
            <dt style={muted}>Tags</dt>
            <dd>{r.tags.join(', ') || '-'}</dd>
            <dt style={muted}>Complexity</dt>
            <dd>{r.changeProfile.complexity === 'UNKNOWN' ? 'Not declared' : r.changeProfile.complexity}</dd>
            <dt style={muted}>DB migration</dt>
            <dd>
              {yesNo(r.changeProfile.hasDbMigration)}
              {r.changeProfile.hasDbMigration &&
                ` (reversible: ${yesNo(r.changeProfile.dbMigrationReversible)})`}
            </dd>
            <dt style={muted}>Required QA</dt>
            <dd>{r.changeProfile.requiredQaSuites.join(', ') || 'Any passing result'}</dd>
            <dt style={muted}>Planned</dt>
            <dd>{r.plannedStart ? new Date(r.plannedStart).toLocaleString() : 'Not set'}</dd>
          </dl>
          <Heading size="xsmall" as="h4">
            Linked Jira issues
          </Heading>
          {r.jiraIssues.length === 0 ? (
            <p style={muted}>None linked.</p>
          ) : (
            <ul>
              {r.jiraIssues.map((i) => (
                <li key={i.key}>
                  <strong>{i.key}</strong> {i.summary} <Lozenge>{i.status}</Lozenge>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section style={card} aria-labelledby="appr-h">
          <Heading size="small" as="h3" id="appr-h">
            Approval
          </Heading>
          {r.assessment ? (
            <>
              <p>
                Required (band {r.assessment.band}): {view.requiredApprovalRoles.join(', ')}. Each role must
                be approved by a different person, and never by the release creator.
              </p>
              <p>
                Remaining:{' '}
                {view.remainingApprovalRoles.length === 0 ? 'none' : view.remainingApprovalRoles.join(', ')}
              </p>
            </>
          ) : (
            <p style={muted}>Approval requirements are known after assessment.</p>
          )}
          {r.approvals.length > 0 && (
            <ul>
              {r.approvals.map((a) => (
                <li key={a.accountId}>
                  <UserName accountId={a.accountId} /> approved as {a.satisfiedRoles.join(', ')}{' '}
                  <span style={muted}>{new Date(a.at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
          {r.rejection && (
            <SectionMessage appearance="error" title="Rejected">
              <p>{r.rejection.reason}</p>
            </SectionMessage>
          )}
          {r.cancellation && (
            <SectionMessage appearance="information" title="Cancelled">
              <p>{r.cancellation.reason}</p>
            </SectionMessage>
          )}

          <div style={{ ...row, marginTop: 12 }}>
            {can('submitForAssessment') && (
              <Button
                appearance="primary"
                isDisabled={busy}
                onClick={() => run('release.submitForAssessment')}
              >
                Assess risk
              </Button>
            )}
            {can('approve') && (
              <Button appearance="primary" isDisabled={busy} onClick={() => run('release.approve')}>
                Approve
              </Button>
            )}
          </div>
          {(can('reject') || can('cancel')) && (
            <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
              <label htmlFor="reason">Reason (required to reject or cancel)</label>
              <Textfield id="reason" value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
              <div style={row}>
                {can('reject') && (
                  <Button
                    appearance="danger"
                    isDisabled={busy || reason.trim().length < 10}
                    onClick={() => run('release.reject', { reason })}
                  >
                    Reject
                  </Button>
                )}
                {can('cancel') && (
                  <Button
                    isDisabled={busy || reason.trim().length < 5}
                    onClick={() => run('release.cancel', { reason })}
                  >
                    Cancel release
                  </Button>
                )}
              </div>
            </div>
          )}
          {view.allowedActions.length === 0 && (
            <p style={muted}>No actions are available to you for this release in its current state.</p>
          )}
        </section>
      </div>

      {r.assessment ? (
        <RiskPanel a={r.assessment} stale={view.assessmentStale} />
      ) : (
        <SectionMessage appearance="information" title="Not assessed yet">
          <p>
            Add evidence, then choose “Assess risk”. Missing evidence is treated as unknown risk, never as
            safe.
          </p>
        </SectionMessage>
      )}

      <div style={grid2}>
        <section style={card} aria-labelledby="evl-h">
          <Heading size="small" as="h3" id="evl-h">
            Evidence ({r.evidence.length})
          </Heading>
          {r.evidence.length === 0 ? (
            <p style={muted}>No evidence yet.</p>
          ) : (
            <ul style={{ display: 'grid', gap: 8 }}>
              {r.evidence.map((e) => (
                <li key={e.id}>
                  <Lozenge
                    appearance={
                      e.outcome === 'PASSED' ? 'success' : e.outcome === 'FAILED' ? 'removed' : 'default'
                    }
                  >
                    {e.outcome}
                  </Lozenge>{' '}
                  <strong>{e.kind.replace(/_/g, ' ')}</strong>
                  {e.suiteId && ` (${e.suiteId})`}: {e.summary}
                  {e.url && (
                    <>
                      {' '}
                      <a href={e.url} target="_blank" rel="noreferrer noopener">
                        link
                      </a>
                    </>
                  )}
                  <div style={muted}>
                    {e.source} · {new Date(e.submittedAt).toLocaleString()} · ref {e.id.slice(0, 8)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        {can('addEvidence') && <EvidenceForm view={view} onDone={setView} />}
      </div>

      <Deployments releaseId={r.id} version={r.version} />

      <section style={card} aria-labelledby="tl-h">
        <Heading size="small" as="h3" id="tl-h">
          Audit timeline
        </Heading>
        <Timeline releaseId={r.id} version={r.version} />
      </section>
    </article>
  );
}
