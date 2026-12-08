import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import Textfield from '@atlaskit/textfield';
import { useState } from 'react';
import { call, type ErrorDetail } from '../api';
import type { IncidentView } from '../incident-types';
import { card, muted, row } from '../styles';
import { RecoveryMonitorPanel } from './RecoveryMonitor';
import { ErrorState } from './States';

const LABEL: Record<string, string> = {
  MITIGATION_EXECUTED: 'Mitigation executed',
  MONITORING_HEALTHY: 'Monitoring healthy (after mitigation)',
  QA_REGRESSION_PASSED: 'QA regression passed',
  SERVICE_OWNER_CONFIRMED: 'Service owner confirmed',
};
const APPEARANCE = {
  MISSING: 'moved',
  PASSED: 'success',
  FAILED: 'removed',
  NOT_APPLICABLE: 'default',
} as const;

export function Recovery({ view, onChanged }: { view: IncidentView; onChanged: (v: IncidentView) => void }) {
  const inc = view.incident;
  const [summary, setSummary] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const can = (a: IncidentView['allowedActions'][number]) => view.allowedActions.includes(a);
  const run = async (name: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    const r = await call<IncidentView>(name, { incidentId: inc.id, expectedVersion: inc.version, ...extra });
    setBusy(false);
    if (r.ok) {
      setSummary('');
      setReason('');
      onChanged(r.data);
    } else setError(r.error);
  };
  const rec = inc.recovery ?? null;
  if (!rec && !can('skipMitigation') && !can('close') && !can('reopen')) return null;

  return (
    <section style={{ ...card, display: 'grid', gap: 10 }} aria-labelledby="rec-h">
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="small" as="h3" id="rec-h">
          Recovery verification
        </Heading>
        {rec && (
          <span style={row}>
            <span style={muted}>Round {rec.round}</span>
            <Lozenge
              appearance={
                rec.status === 'READY' || rec.status === 'CONFIRMED'
                  ? 'success'
                  : rec.status === 'FAILED'
                    ? 'removed'
                    : 'moved'
              }
              isBold
            >
              {rec.status.replace('_', ' ')}
            </Lozenge>
          </span>
        )}
      </div>
      {error && <ErrorState error={error} />}
      {rec?.status === 'FAILED' && (
        <SectionMessage appearance="error" title="Verification failed: investigation reopened">
          <p>
            A recovery check failed. Find the cause and mitigate again; a new verification round then starts.
          </p>
        </SectionMessage>
      )}
      {inc.status === 'INVESTIGATING' &&
        inc.recoveryHistory?.at(-1)?.outcome === 'REGRESSED_AFTER_RESTORE' && (
          <SectionMessage appearance="error" title="Reopened automatically: regression after restoration">
            <p>{inc.recoveryHistory.at(-1)?.reasons.join(' ')}</p>
          </SectionMessage>
        )}
      {rec && <RecoveryMonitorPanel view={view} onChanged={onChanged} />}
      {rec && (
        <ul style={{ display: 'grid', gap: 8, paddingLeft: 0, listStyle: 'none' }}>
          {rec.checks.map((c) => (
            <li key={c.id} style={{ display: 'grid', gap: 4 }}>
              <div style={row}>
                <Lozenge appearance={APPEARANCE[c.status]}>{c.status.replace('_', ' ')}</Lozenge>
                <strong>
                  {c.requirement === 'MONITORING_HEALTHY' && rec.monitor
                    ? 'Monitoring healthy (decided by the recovery policy)'
                    : (LABEL[c.requirement] ?? c.requirement)}
                </strong>
                {c.serviceId && <span>{view.serviceNames[c.serviceId] ?? c.serviceId}</span>}
              </div>
              {(c.verifiedBy || c.note) && (
                <span style={muted}>
                  {c.verifiedBy && `by ${c.verifiedBy}`} {c.at && `· ${new Date(c.at).toLocaleString()}`}{' '}
                  {c.note && `· ${c.note}`}
                </span>
              )}
              {view.submittableChecks.includes(c.id) && (
                <div style={row}>
                  <Button
                    isDisabled={busy || summary.trim().length < 3}
                    onClick={() =>
                      run('incident.submitRecoveryCheck', { checkId: c.id, outcome: 'PASSED', summary })
                    }
                  >
                    Mark passed
                  </Button>
                  <Button
                    appearance="danger"
                    isDisabled={busy || summary.trim().length < 3}
                    onClick={() =>
                      run('incident.submitRecoveryCheck', { checkId: c.id, outcome: 'FAILED', summary })
                    }
                  >
                    Mark failed
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {view.submittableChecks.length > 0 && (
        <div style={{ display: 'grid', gap: 4 }}>
          <label htmlFor="rec-summary">Evidence for the check you submit (required)</label>
          <Textfield
            id="rec-summary"
            value={summary}
            onChange={(e) => setSummary(e.currentTarget.value)}
            placeholder="e.g. p99 180 ms, error rate 0.1% for 15 min"
          />
        </div>
      )}
      {rec && rec.status === 'NOT_READY' && (
        <p style={muted}>
          Waiting for:{' '}
          {rec.checks
            .filter((c) => c.status === 'MISSING')
            .map((c) => (c.serviceId ? `${LABEL[c.requirement]} (${c.serviceId})` : LABEL[c.requirement]))
            .join(', ')}
          . Monitoring and QA results can also arrive automatically from signed pipeline events.
        </p>
      )}
      <div style={row}>
        {can('confirmRestoration') && (
          <Button appearance="primary" isDisabled={busy} onClick={() => run('incident.confirmRestoration')}>
            Confirm service restored
          </Button>
        )}
        {can('close') && (
          <Button appearance="primary" isDisabled={busy} onClick={() => run('incident.close')}>
            Close incident
          </Button>
        )}
      </div>
      {(can('skipMitigation') || can('reopen')) && (
        <div style={{ display: 'grid', gap: 4 }}>
          <label htmlFor="rec-reason">
            {can('reopen') ? 'Reopen reason' : 'Why is no mitigation needed?'} (at least 10 characters)
          </label>
          <Textfield id="rec-reason" value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <div style={row}>
            {can('skipMitigation') && (
              <Button
                isDisabled={busy || reason.trim().length < 10}
                onClick={() => run('incident.skipMitigation', { reason })}
              >
                No mitigation needed: start verification
              </Button>
            )}
            {can('reopen') && (
              <Button
                appearance="warning"
                isDisabled={busy || reason.trim().length < 10}
                onClick={() => run('incident.reopen', { reason })}
              >
                Reopen incident
              </Button>
            )}
          </div>
        </div>
      )}
      {(inc.recoveryHistory?.length ?? 0) > 0 && (
        <details>
          <summary>Verification history ({inc.recoveryHistory?.length} concluded rounds)</summary>
          <ul>
            {inc.recoveryHistory?.map((h) => (
              <li key={`${h.round}-${h.at}-${h.outcome}`}>
                Round {h.round}: {h.outcome.replace(/_/g, ' ').toLowerCase()}
                {h.monitorStatus && ` (monitor ${h.monitorStatus.replace('_', ' ')})`} at{' '}
                {new Date(h.at).toLocaleString()}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p style={muted}>
        Restored, closed and prevention-complete are tracked separately. Closing a P1/P2 requires a published
        postmortem.
      </p>
    </section>
  );
}
