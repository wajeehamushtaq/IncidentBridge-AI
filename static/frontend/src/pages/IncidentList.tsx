import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import Textfield from '@atlaskit/textfield';
import { useState, type FormEvent } from 'react';
import { call, type ErrorDetail } from '../api';
import { StatusBadge } from '../components/Badges';
import { ErrorState, Loading } from '../components/States';
import { CLASSIFICATION_LABEL, type IncidentSummary, type IncidentView } from '../incident-types';
import { card, linkButton, muted, row, select, table, td, th } from '../styles';
import { useResource } from '../useResource';

interface Options {
  configured: boolean;
  services: { id: string; name: string }[];
  canDeclare: boolean;
}

export const SeverityBadge = ({ severity }: { severity: string }) => (
  <Lozenge
    appearance={severity === 'P1' ? 'removed' : severity === 'P2' ? 'moved' : 'default'}
    isBold={severity === 'P1'}
  >
    {severity}
  </Lozenge>
);

function DeclareForm({
  options,
  onCreated,
  onCancel,
}: {
  options: Options;
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [services, setServices] = useState<string[]>([]);
  const [severity, setSeverity] = useState('P2');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await call<IncidentView>('incident.declare', {
      title,
      description,
      serviceIds: services,
      severity,
    });
    setBusy(false);
    if (r.ok) onCreated(r.data.incident.id);
    else setError(r.error);
  };

  return (
    <form
      onSubmit={submit}
      style={{ ...card, display: 'grid', gap: 12, maxWidth: 720 }}
      aria-labelledby="declare-h"
    >
      <Heading size="small" as="h3" id="declare-h">
        Declare an incident
      </Heading>
      {error && <ErrorState error={error} />}
      <label htmlFor="inc-title">Title *</label>
      <Textfield
        id="inc-title"
        value={title}
        onChange={(e) => setTitle(e.currentTarget.value)}
        maxLength={200}
      />
      <label htmlFor="inc-desc">What is happening?</label>
      <TextArea
        id="inc-desc"
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
        maxLength={4000}
      />
      <fieldset>
        <legend>Affected services *</legend>
        <div style={row}>
          {options.services.map((s) => (
            <label key={s.id} style={{ ...row, marginRight: 12 }}>
              <input
                type="checkbox"
                checked={services.includes(s.id)}
                onChange={() =>
                  setServices(
                    services.includes(s.id) ? services.filter((x) => x !== s.id) : [...services, s.id],
                  )
                }
              />
              {s.name}
            </label>
          ))}
        </div>
      </fieldset>
      <label style={row}>
        Severity
        <select style={select} value={severity} onChange={(e) => setSeverity(e.currentTarget.value)}>
          {['P1', 'P2', 'P3', 'P4'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <div style={row}>
        <Button
          type="submit"
          appearance="primary"
          isDisabled={busy || title.trim().length < 5 || services.length === 0}
        >
          {busy ? 'Declaring…' : 'Declare incident'}
        </Button>
        <Button appearance="subtle" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function IncidentList({ onOpen }: { onOpen: (id: string) => void }) {
  const [openOnly, setOpenOnly] = useState(true);
  const [declaring, setDeclaring] = useState(false);
  const [options] = useResource(() => call<Options>('incident.formOptions'));
  const [list, reload] = useResource(() =>
    call<{ items: IncidentSummary[] }>('incident.list', { openOnly, limit: 50 }),
  );
  const canDeclare = options.status === 'ready' && options.data.configured && options.data.canDeclare;

  return (
    <section aria-labelledby="inc-h" style={{ display: 'grid', gap: 16 }}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="medium" as="h2" id="inc-h">
          Incidents
        </Heading>
        <div style={row}>
          <label style={row}>
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => {
                setOpenOnly(e.currentTarget.checked);
                setTimeout(reload, 0);
              }}
            />
            Open only
          </label>
          <Button onClick={reload}>Refresh</Button>
          {canDeclare && !declaring && (
            <Button appearance="primary" onClick={() => setDeclaring(true)}>
              Declare incident
            </Button>
          )}
        </div>
      </div>
      {declaring && options.status === 'ready' && (
        <DeclareForm options={options.data} onCreated={onOpen} onCancel={() => setDeclaring(false)} />
      )}
      <p style={muted}>
        Incidents are also opened automatically from signed monitoring alerts. Repeated alerts are merged into
        one incident. In this demo, alerts come from a labelled simulator.
      </p>
      {list.status === 'loading' && <Loading label="Loading incidents…" />}
      {list.status === 'error' && <ErrorState error={list.error} onRetry={reload} />}
      {list.status === 'ready' && list.data.items.length === 0 && (
        <SectionMessage appearance="success" title={openOnly ? 'No open incidents' : 'No incidents yet'}>
          <p>Nothing needs attention right now.</p>
        </SectionMessage>
      )}
      {list.status === 'ready' && list.data.items.length > 0 && (
        <table style={table}>
          <thead>
            <tr>
              <th style={th} scope="col">
                Incident
              </th>
              <th style={th} scope="col">
                Severity
              </th>
              <th style={th} scope="col">
                Status
              </th>
              <th style={th} scope="col">
                Likely cause
              </th>
              <th style={th} scope="col">
                Alerts
              </th>
              <th style={th} scope="col">
                Detected
              </th>
            </tr>
          </thead>
          <tbody>
            {list.data.items.map((i) => (
              <tr key={i.id}>
                <td style={td}>
                  <button type="button" style={linkButton} onClick={() => onOpen(i.id)}>
                    {i.title}
                  </button>
                  <div style={muted}>{i.serviceIds.join(', ')}</div>
                </td>
                <td style={td}>
                  <SeverityBadge severity={i.severity} />
                </td>
                <td style={td}>
                  <StatusBadge status={i.status} />
                </td>
                <td style={td}>{CLASSIFICATION_LABEL[i.classification] ?? i.classification}</td>
                <td style={td}>{i.alertCount}</td>
                <td style={td}>
                  <span style={muted}>{new Date(i.detectedAt).toLocaleString()}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
