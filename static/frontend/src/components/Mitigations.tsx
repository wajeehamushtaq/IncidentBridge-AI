import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import Textfield from '@atlaskit/textfield';
import { useEffect, useState, type FormEvent } from 'react';
import { call, type ErrorDetail } from '../api';
import { MITIGATION_TYPES, type IncidentEvidence, type MitigationView } from '../incident-types';
import { card, muted, row, select } from '../styles';
import { useResource } from '../useResource';
import { ErrorState, Loading } from './States';
import { UserName } from './UserName';

function ProposeForm({
  incidentId,
  evidence,
  onDone,
}: {
  incidentId: string;
  evidence: IncidentEvidence[];
  onDone: () => void;
}) {
  const [type, setType] = useState('ROLLBACK');
  const [description, setDescription] = useState('');
  const [riskNote, setRiskNote] = useState('');
  const [refs, setRefs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await call<MitigationView>('mitigation.propose', {
      incidentId,
      type,
      description,
      riskNote,
      evidenceRefs: refs,
    });
    setBusy(false);
    if (r.ok) {
      setDescription('');
      setRiskNote('');
      setRefs([]);
      onDone();
    } else setError(r.error);
  };
  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 8 }} aria-labelledby="propose-h">
      <Heading size="xsmall" as="h4" id="propose-h">
        Propose a mitigation
      </Heading>
      {error && <ErrorState error={error} />}
      <label style={row}>
        Type
        <select style={select} value={type} onChange={(e) => setType(e.currentTarget.value)}>
          {MITIGATION_TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replace('_', ' ').toLowerCase()}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="mit-desc">What will be done? *</label>
      <TextArea
        id="mit-desc"
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
        maxLength={2000}
      />
      <label htmlFor="mit-risk">Risk note (blast radius, reversibility)</label>
      <Textfield id="mit-risk" value={riskNote} onChange={(e) => setRiskNote(e.currentTarget.value)} />
      {evidence.length > 0 && (
        <fieldset>
          <legend>Supporting evidence</legend>
          {evidence.slice(0, 10).map((ev) => (
            <label key={ev.id} style={{ ...row, marginBottom: 4 }}>
              <input
                type="checkbox"
                checked={refs.includes(ev.id)}
                onChange={() =>
                  setRefs(refs.includes(ev.id) ? refs.filter((x) => x !== ev.id) : [...refs, ev.id])
                }
              />
              {ev.kind.replace(/_/g, ' ')}: {ev.summary.slice(0, 80)}
            </label>
          ))}
        </fieldset>
      )}
      <div>
        <Button type="submit" appearance="primary" isDisabled={busy || description.trim().length < 5}>
          {busy ? 'Proposing…' : 'Propose for approval'}
        </Button>
      </div>
      <p style={muted}>
        IncidentBridge never executes infrastructure changes. Approved mitigations become a Jira task for the
        executing team, which records the result here.
      </p>
    </form>
  );
}

function Proposal({ v, onChanged }: { v: MitigationView; onChanged: () => void }) {
  const p = v.proposal;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const can = (a: MitigationView['allowedActions'][number]) => v.allowedActions.includes(a);
  const run = async (name: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    const r = await call<MitigationView>(name, { mitigationId: p.id, expectedVersion: p.version, ...extra });
    setBusy(false);
    if (r.ok) {
      setText('');
      onChanged();
    } else setError(r.error);
  };
  const minutesLeft = Math.round((Date.parse(p.expiresAt) - Date.now()) / 60_000);
  return (
    <li style={{ ...card, listStyle: 'none', display: 'grid', gap: 6 }}>
      <div style={row}>
        <Lozenge
          appearance={
            p.status === 'VERIFIED'
              ? 'success'
              : ['REJECTED', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(p.status)
                ? 'removed'
                : 'inprogress'
          }
        >
          {p.status.replace('_', ' ')}
        </Lozenge>
        <strong>{p.type.replace('_', ' ')}</strong>
        <Lozenge
          appearance={p.risk.level === 'HIGH' ? 'removed' : p.risk.level === 'MEDIUM' ? 'moved' : 'success'}
        >
          risk {p.risk.level}
        </Lozenge>
      </div>
      <div style={{ whiteSpace: 'pre-wrap' }}>{p.description}</div>
      {p.riskNote && <div style={muted}>Risk note: {p.riskNote}</div>}
      {p.risk.warnings.map((w) => (
        <SectionMessage key={w} appearance="warning">
          <p>{w}</p>
        </SectionMessage>
      ))}
      <div style={muted}>
        Required approvers: {p.requiredRoles.join(', ')} · remaining: {v.remainingRoles.join(', ') || 'none'}
        {['AWAITING_APPROVAL', 'APPROVED'].includes(p.status) &&
          ` · expires in ${Math.max(0, minutesLeft)} min`}
        {p.invalidations > 0 && ` · approvals reset ${p.invalidations}× after new evidence`}
      </div>
      {p.approvals.length > 0 && (
        <div style={muted}>
          Approved by:{' '}
          {p.approvals.map((a, i) => (
            <span key={a.accountId}>
              {i > 0 && ', '}
              <UserName accountId={a.accountId} /> ({a.role})
            </span>
          ))}
        </div>
      )}
      {p.execution && (
        <div>
          Execution by <UserName accountId={p.execution.by} />
          {p.execution.outcome &&
            `: ${p.execution.outcome}${p.execution.summary ? `, ${p.execution.summary}` : ''}`}
        </div>
      )}
      {p.rejection && <div style={muted}>Rejected: {p.rejection.reason}</div>}
      {p.cancellation && <div style={muted}>Cancelled: {p.cancellation.reason}</div>}
      {error && <ErrorState error={error} />}
      <div style={row}>
        {can('approve') && (
          <Button appearance="primary" isDisabled={busy} onClick={() => run('mitigation.approve')}>
            Approve
          </Button>
        )}
        {can('startExecution') && (
          <Button appearance="primary" isDisabled={busy} onClick={() => run('mitigation.startExecution')}>
            Start execution
          </Button>
        )}
      </div>
      {(can('reject') || can('cancel') || can('recordExecution')) && (
        <div style={{ display: 'grid', gap: 6 }}>
          <label htmlFor={`txt-${p.id}`}>
            {can('recordExecution') ? 'Execution result summary' : 'Reason'}
          </label>
          <Textfield id={`txt-${p.id}`} value={text} onChange={(e) => setText(e.currentTarget.value)} />
          <div style={row}>
            {can('recordExecution') && (
              <>
                <Button
                  appearance="primary"
                  isDisabled={busy || !text.trim()}
                  onClick={() => run('mitigation.recordExecution', { outcome: 'SUCCESS', summary: text })}
                >
                  Record success
                </Button>
                <Button
                  appearance="danger"
                  isDisabled={busy || !text.trim()}
                  onClick={() => run('mitigation.recordExecution', { outcome: 'FAILURE', summary: text })}
                >
                  Record failure
                </Button>
              </>
            )}
            {can('reject') && (
              <Button
                appearance="danger"
                isDisabled={busy || text.trim().length < 10}
                onClick={() => run('mitigation.reject', { reason: text })}
              >
                Reject
              </Button>
            )}
            {can('cancel') && (
              <Button
                isDisabled={busy || text.trim().length < 5}
                onClick={() => run('mitigation.cancel', { reason: text })}
              >
                Cancel proposal
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export function Mitigations({
  incidentId,
  version,
  canPropose,
  evidence,
  onIncidentChanged,
}: {
  incidentId: string;
  version: number;
  canPropose: boolean;
  evidence: IncidentEvidence[];
  onIncidentChanged: () => void;
}) {
  const [state, reload] = useResource(() => call<MitigationView[]>('mitigation.list', { incidentId }));
  useEffect(reload, [version, reload]);
  const changed = () => {
    reload();
    onIncidentChanged();
  };
  return (
    <section style={{ ...card, display: 'grid', gap: 12 }} aria-labelledby="mit-h">
      <Heading size="small" as="h3" id="mit-h">
        Mitigation
      </Heading>
      {state.status === 'loading' && <Loading label="Loading mitigations…" />}
      {state.status === 'error' && <ErrorState error={state.error} onRetry={reload} />}
      {state.status === 'ready' && state.data.length === 0 && (
        <p style={muted}>No mitigation proposed yet.</p>
      )}
      {state.status === 'ready' && state.data.length > 0 && (
        <ul style={{ display: 'grid', gap: 8, paddingLeft: 0 }}>
          {state.data.map((v) => (
            <Proposal key={v.proposal.id} v={v} onChanged={changed} />
          ))}
        </ul>
      )}
      {canPropose && <ProposeForm incidentId={incidentId} evidence={evidence} onDone={changed} />}
    </section>
  );
}
