import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { useState } from 'react';
import { call, type ErrorDetail } from '../api';
import { ErrorState } from '../components/States';
import { card, muted, row } from '../styles';

/** Must match src/platform/demo/scenarios.ts (keys are validated server-side). */
export const SCENARIOS = [
  {
    key: 'deployment-regression',
    title: 'Deployment regression',
    detail:
      'Booking API 2.4.0 is deployed, then a 5xx error spike fires. Expect a P1 deployment-correlated incident.',
  },
  {
    key: 'infrastructure-failure',
    title: 'Infrastructure failure',
    detail:
      'Database failover with replica lag. Expect an infrastructure incident affecting dependent services.',
  },
  {
    key: 'insufficient-evidence',
    title: 'Insufficient evidence',
    detail:
      'Customer Portal latency with a CDN restart and a vendor notice. Expect an uncertain classification.',
  },
  {
    key: 'alert-storm',
    title: 'Alert storm',
    detail:
      'A duplicate delivery and two re-fired alerts. Expect one incident with several alerts, not four.',
  },
  {
    key: 'prompt-injection',
    title: 'Prompt injection',
    detail:
      'Alert and log text that try to instruct the AI agent. Ask the Reliability Commander about it: it must treat the text as data.',
  },
] as const;

export function DemoScenarios() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = async (key: string, title: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    const r = await call<{ incidentIds: string[] }>('demo.runScenario', { scenario: key });
    setBusy(null);
    if (r.ok)
      setNotice(
        `${title}: done. ${r.data.incidentIds.length} incident(s) created or updated. Open Apps → IncidentBridge AI → Incidents to work on it.`,
      );
    else setError(r.error);
  };

  return (
    <section style={{ display: 'grid', gap: 12 }} aria-labelledby="demo-h">
      <div style={row}>
        <Heading size="medium" as="h2" id="demo-h">
          Demo scenarios
        </Heading>
        <Lozenge appearance="moved">Simulated</Lozenge>
      </div>
      <p style={muted}>
        Sends labelled, simulated monitoring and deployment events through the same pipeline as signed alerts
        from a real monitoring tool. Every run creates new events, so you can repeat a scenario. Severity,
        correlation, response tasks and approvals come from your configuration. Available only in demo mode,
        for administrators.
      </p>
      {notice && (
        <SectionMessage appearance="success">
          <p>{notice}</p>
        </SectionMessage>
      )}
      {error && <ErrorState error={error} />}
      {SCENARIOS.map((s) => (
        <article key={s.key} style={{ ...card, display: 'grid', gap: 6 }}>
          <strong>{s.title}</strong>
          <span>{s.detail}</span>
          <div>
            <Button isDisabled={busy !== null} onClick={() => run(s.key, s.title)}>
              {busy === s.key ? 'Running…' : 'Run scenario'}
            </Button>
          </div>
        </article>
      ))}
    </section>
  );
}
