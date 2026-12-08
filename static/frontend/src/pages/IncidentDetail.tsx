import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import Textfield from '@atlaskit/textfield';
import { useEffect, useState, type FormEvent } from 'react';
import { call, type ErrorDetail } from '../api';
import { StatusBadge } from '../components/Badges';
import { AskCommander } from '../components/AskCommander';
import { ContextGraph } from '../components/ContextGraph';
import { Mitigations } from '../components/Mitigations';
import { PostmortemPanel } from '../components/PostmortemPanel';
import { Recovery } from '../components/Recovery';
import { ResponseTasks } from '../components/ResponseTasks';
import { ErrorState, Loading } from '../components/States';
import { CLASSIFICATION_LABEL, USER_EVIDENCE_KINDS, type IncidentView } from '../incident-types';
import type { AuditRecord } from '../release-types';
import { card, grid2, linkButton, muted, row, select } from '../styles';
import { useResource } from '../useResource';
import { SeverityBadge } from './IncidentList';
import { UserName, useUserNames } from '../components/UserName';

function EvidenceForm({ view, onDone }: { view: IncidentView; onDone: (v: IncidentView) => void }) {
  const [kind, setKind] = useState('MANUAL_NOTE');
  const [summary, setSummary] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [stance, setStance] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const [hypothesis, direction] = stance.split(':');
    const r = await call<IncidentView>('incident.addEvidence', {
      incidentId: view.incident.id,
      expectedVersion: view.incident.version,
      evidence: {
        kind,
        summary,
        serviceId: serviceId || null,
        ...(hypothesis && direction ? { stance: { hypothesis, direction } } : {}),
      },
    });
    setBusy(false);
    if (r.ok) {
      setSummary('');
      setStance('');
      onDone(r.data);
    } else setError(r.error);
  };
  return (
    <form onSubmit={submit} style={{ ...card, display: 'grid', gap: 8 }} aria-labelledby="iev-h">
      <Heading size="xsmall" as="h4" id="iev-h">
        Add evidence
      </Heading>
      {error && <ErrorState error={error} />}
      <div style={row}>
        <label style={row}>
          Kind
          <select style={select} value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
            {USER_EVIDENCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {k.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </label>
        <label style={row}>
          Service
          <select style={select} value={serviceId} onChange={(e) => setServiceId(e.currentTarget.value)}>
            <option value="">(none)</option>
            {Object.entries(view.serviceNames).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label style={row}>
          Stance
          <select style={select} value={stance} onChange={(e) => setStance(e.currentTarget.value)}>
            <option value="">Neutral</option>
            {['DEPLOYMENT', 'INFRASTRUCTURE', 'THIRD_PARTY'].flatMap((h) =>
              ['SUPPORTS', 'CONTRADICTS'].map((d) => (
                <option key={`${h}:${d}`} value={`${h}:${d}`}>
                  {d === 'SUPPORTS' ? 'Supports' : 'Contradicts'} {h.toLowerCase().replace('_', '-')}
                </option>
              )),
            )}
          </select>
        </label>
      </div>
      <label htmlFor="iev-summary">Summary *</label>
      <TextArea
        id="iev-summary"
        value={summary}
        onChange={(e) => setSummary(e.currentTarget.value)}
        maxLength={2000}
      />
      <p style={muted}>
        Evidence text is stored as data, with secrets redacted. It is never treated as instructions.
      </p>
      <div>
        <Button type="submit" isDisabled={busy || !summary.trim()}>
          {busy ? 'Adding…' : 'Add evidence'}
        </Button>
      </div>
    </form>
  );
}

function Timeline({ incidentId, version }: { incidentId: string; version: number }) {
  const [items, reload] = useResource(() => call<AuditRecord[]>('incident.timeline', { incidentId }));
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
          <code>{a.action}</code>{' '}
          <span style={muted}>
            {a.actor.accountId ? <UserName accountId={a.actor.accountId} /> : a.actor.type} ·{' '}
            {new Date(a.at).toLocaleString()}
          </span>
          {a.reasons.length > 0 && <div style={muted}>{a.reasons.join(' · ')}</div>}
        </li>
      ))}
    </ol>
  );
}

export function IncidentDetail({ incidentId, onBack }: { incidentId: string; onBack: () => void }) {
  const [state, reload] = useResource(() => call<IncidentView>('incident.get', { incidentId }));
  const [view, setView] = useState<IncidentView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [severity, setSeverity] = useState('P2');
  const [commander, setCommander] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const nameOf = useUserNames(view?.commanderCandidates ?? []);

  useEffect(() => {
    if (state.status === 'ready') {
      setView(state.data);
      setSeverity(state.data.incident.severity);
      setCommander(state.data.commanderCandidates[0] ?? '');
    }
  }, [state]);

  if (state.status === 'loading' && !view) return <Loading label="Loading incident…" />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />;
  if (!view) return <Loading label="Loading incident…" />;

  const inc = view.incident;
  const can = (a: IncidentView['allowedActions'][number]) => view.allowedActions.includes(a);
  const run = async (name: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    const r = await call<IncidentView>(name, { incidentId: inc.id, expectedVersion: inc.version, ...extra });
    setBusy(false);
    if (r.ok) {
      setView(r.data);
      setNote('');
      setReason('');
    } else {
      setError(r.error);
      if (r.error.code === 'CONFLICT') reload();
    }
  };
  const classAppearance =
    inc.classification === 'INSUFFICIENT_EVIDENCE' || inc.classification === 'UNKNOWN'
      ? 'moved'
      : 'inprogress';

  return (
    <article style={{ display: 'grid', gap: 16 }} aria-labelledby="inc-title">
      <button type="button" style={linkButton} onClick={onBack}>
        ← All incidents
      </button>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <div style={row}>
          <SeverityBadge severity={inc.severity} />
          <Heading size="medium" as="h2" id="inc-title">
            {inc.title}
          </Heading>
          <StatusBadge status={inc.status} />
        </div>
        <span style={muted}>
          v{inc.version} · detected {new Date(inc.detectedAt).toLocaleString()} ·{' '}
          {inc.source === 'ALERT' ? `${inc.alertCount} alert(s)` : 'declared manually'}
        </span>
      </div>
      <AskCommander
        label="Ask Reliability Commander"
        prompt={`Explain incident ${inc.id}: facts, hypotheses, unknowns, team blockers and recommended next steps by role.`}
      />
      {error && <ErrorState error={error} />}

      <SectionMessage
        appearance={classAppearance === 'moved' ? 'warning' : 'information'}
        title={`Assessment: ${CLASSIFICATION_LABEL[inc.classification] ?? inc.classification}`}
      >
        {inc.classificationReasons.map((r) => (
          <p key={r}>{r}</p>
        ))}
        <p style={muted}>Correlation is not causation. A cause is confirmed only by a person.</p>
      </SectionMessage>

      <div style={grid2}>
        <section style={card} aria-labelledby="impact-h">
          <Heading size="small" as="h3" id="impact-h">
            Impact
          </Heading>
          {inc.description && <p style={{ whiteSpace: 'pre-wrap' }}>{inc.description}</p>}
          <p>
            Observed on: <strong>{inc.serviceIds.map((s) => view.serviceNames[s] ?? s).join(', ')}</strong>
          </p>
          <p>
            Potentially affected: {inc.affectedServiceIds.map((s) => view.serviceNames[s] ?? s).join(', ')}
          </p>
          <p style={muted}>
            Tier {inc.businessImpact.tier ?? 'unknown'} ·{' '}
            {inc.businessImpact.customerFacing === null
              ? 'customer impact unknown'
              : inc.businessImpact.customerFacing
                ? 'customer-facing'
                : 'internal'}
          </p>
          <p>
            Commander:{' '}
            {inc.commanderId ? (
              <UserName accountId={inc.commanderId} />
            ) : (
              <span style={muted}>not assigned</span>
            )}
          </p>
        </section>

        <section style={card} aria-labelledby="actions-h">
          <Heading size="small" as="h3" id="actions-h">
            Response
          </Heading>
          {can('triage') && (
            <div style={{ display: 'grid', gap: 8 }}>
              <div style={row}>
                <label style={row}>
                  Severity
                  <select
                    style={select}
                    value={severity}
                    onChange={(e) => setSeverity(e.currentTarget.value)}
                  >
                    {['P1', 'P2', 'P3', 'P4'].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label style={row}>
                  Commander
                  <select
                    style={select}
                    value={commander}
                    onChange={(e) => setCommander(e.currentTarget.value)}
                  >
                    {view.commanderCandidates.length === 0 && (
                      <option value="">No incident commanders configured</option>
                    )}
                    {view.commanderCandidates.map((c) => (
                      <option key={c} value={c}>
                        {nameOf(c)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div>
                <Button
                  appearance="primary"
                  isDisabled={busy || !commander}
                  onClick={() => run('incident.triage', { severity, commanderAccountId: commander })}
                >
                  Triage
                </Button>
              </div>
            </div>
          )}
          {can('startInvestigation') && (
            <Button appearance="primary" isDisabled={busy} onClick={() => run('incident.startInvestigation')}>
              Start investigation
            </Button>
          )}
          {can('dismiss') && (
            <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
              <label htmlFor="dismiss-reason">
                Dismiss as false positive (reason, at least 10 characters)
              </label>
              <Textfield
                id="dismiss-reason"
                value={reason}
                onChange={(e) => setReason(e.currentTarget.value)}
              />
              <div>
                <Button
                  isDisabled={busy || reason.trim().length < 10}
                  onClick={() => run('incident.dismiss', { reason })}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          )}
          {view.allowedActions.length === 0 && (
            <p style={muted}>No response actions are available to you right now.</p>
          )}
        </section>
      </div>

      <section style={card} aria-labelledby="causes-h">
        <Heading size="small" as="h3" id="causes-h">
          Suspected causes
        </Heading>
        {inc.suspectedCauses.length === 0 ? (
          <p style={muted}>No hypotheses yet. Add evidence to help narrow it down.</p>
        ) : (
          <ul style={{ display: 'grid', gap: 12, listStyle: 'none', paddingLeft: 0 }}>
            {inc.suspectedCauses.map((c) => (
              <li key={c.id} style={{ display: 'grid', gap: 4 }}>
                <div style={row}>
                  <Lozenge
                    appearance={
                      c.status === 'CONFIRMED' ? 'success' : c.status === 'REJECTED' ? 'removed' : 'moved'
                    }
                  >
                    {c.status}
                  </Lozenge>
                  <Lozenge>{c.confidence} confidence</Lozenge>
                  <strong>{c.title}</strong>
                </div>
                <span style={muted}>
                  Supporting: {c.supportingEvidence.length} · Contradicting: {c.contradictingEvidence.length}
                  {c.decidedBy && ` · decided by ${c.decidedBy}: ${c.decisionNote ?? ''}`}
                </span>
                {can('decideCause') && c.status === 'HYPOTHESIS' && (
                  <div style={row}>
                    <Button
                      isDisabled={busy || note.trim().length < 5}
                      onClick={() =>
                        run('incident.decideCause', { causeId: c.id, decision: 'CONFIRMED', note })
                      }
                    >
                      Confirm cause
                    </Button>
                    <Button
                      isDisabled={busy || note.trim().length < 5}
                      onClick={() =>
                        run('incident.decideCause', { causeId: c.id, decision: 'REJECTED', note })
                      }
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {can('decideCause') && (
          <div style={{ display: 'grid', gap: 4 }}>
            <label htmlFor="cause-note">Decision note (required to confirm or reject)</label>
            <Textfield id="cause-note" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          </div>
        )}
        {view.relatedDeployments.length > 0 && (
          <>
            <Heading size="xsmall" as="h4">
              Related deployments
            </Heading>
            <ul>
              {view.relatedDeployments.map((d) => (
                <li key={d.deploymentId}>
                  {d.serviceId} {d.version} ({d.phase}
                  {d.completedAt && ` ${new Date(d.completedAt).toLocaleString()}`}){' '}
                  {d.unapproved && <Lozenge appearance="removed">unapproved release</Lozenge>}{' '}
                  <Lozenge>simulated source</Lozenge>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <ContextGraph incidentId={inc.id} version={inc.version} />

      <ResponseTasks
        incidentId={inc.id}
        version={inc.version}
        canSync={view.allowedActions.includes('addEvidence')}
      />

      <Mitigations
        incidentId={inc.id}
        version={inc.version}
        canPropose={
          ['INVESTIGATING', 'MITIGATING'].includes(inc.status) && view.allowedActions.includes('addEvidence')
        }
        evidence={view.rankedEvidence}
        onIncidentChanged={reload}
      />

      <Recovery view={view} onChanged={setView} />

      <PostmortemPanel incidentId={inc.id} incidentVersion={inc.version} />

      <div style={grid2}>
        <section style={card} aria-labelledby="ev-h">
          <Heading size="small" as="h3" id="ev-h">
            Evidence, ranked ({view.rankedEvidence.length})
          </Heading>
          <ol style={{ display: 'grid', gap: 8, paddingLeft: 16 }}>
            {view.rankedEvidence.map((e) => (
              <li key={e.id}>
                <strong>{e.kind.replace(/_/g, ' ')}</strong> <span style={muted}>rank {e.rank}</span>
                {e.stance && (
                  <Lozenge appearance={e.stance.direction === 'SUPPORTS' ? 'success' : 'removed'}>
                    {e.stance.direction.toLowerCase()} {e.stance.hypothesis.toLowerCase()}
                  </Lozenge>
                )}
                <div>{e.summary}</div>
                <div style={muted}>
                  {e.source === 'SIMULATOR' ? 'simulated source' : e.source.toLowerCase()} ·{' '}
                  {e.serviceId ? (view.serviceNames[e.serviceId] ?? e.serviceId) : 'no service'} ·{' '}
                  {new Date(e.observedAt).toLocaleString()} · ref {e.id.slice(0, 8)}
                </div>
              </li>
            ))}
          </ol>
        </section>
        {can('addEvidence') && <EvidenceForm view={view} onDone={setView} />}
      </div>

      <section style={card} aria-labelledby="itl-h">
        <Heading size="small" as="h3" id="itl-h">
          Audit timeline
        </Heading>
        <Timeline incidentId={inc.id} version={inc.version} />
      </section>
    </article>
  );
}
