import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { useCallback, useEffect, useState } from 'react';
import { call, type ErrorDetail } from '../api';
import { ErrorState } from '../components/States';
import { card, muted, row, select } from '../styles';

/**
 * Fallback catalogue, shown until the server list loads. Keys must match src/platform/demo/scenarios.ts
 * (validated server-side); titles, descriptions and expected outcomes come from the server (demo.listScenarios).
 */
export const SCENARIOS = [
  { key: 'deployment-regression', label: 'A', title: 'Deployment regression' },
  { key: 'database-migration-failure', label: 'B', title: 'Database migration failure' },
  { key: 'dependency-outage', label: 'C', title: 'Third-party dependency outage' },
  { key: 'infrastructure-failure', label: 'D', title: 'Infrastructure failure' },
  { key: 'insufficient-evidence', label: 'E', title: 'Insufficient evidence' },
  { key: 'alert-storm', label: 'F', title: 'Alert storm' },
  { key: 'prompt-injection', label: 'G', title: 'Prompt injection' },
] as const;

const PROFILES = [
  { value: 'RECOVERING', label: 'Recovering (healthy after 1 minute)' },
  { value: 'REGRESSING', label: 'Regressing (healthy 2 minutes, then errors)' },
  { value: 'NOT_RECOVERING', label: 'Not recovering (stays degraded)' },
] as const;

interface ScenarioView {
  key: string;
  label: string;
  title: string;
  description?: string;
  expected?: string[];
  lastRun?: { at: string; incidentIds: string[]; open: string[] } | null;
}
interface Profile {
  serviceId: string;
  name: string;
  profile: string;
}
interface ResetResult {
  archived: string[];
  failed: { incidentId: string; reason: string }[];
  telemetryProfilesReset: number;
  kept: string;
}

export function DemoScenarios() {
  const [scenarios, setScenarios] = useState<ScenarioView[]>([...SCENARIOS]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [s, p] = await Promise.all([
      call<{ scenarios: ScenarioView[] }>('demo.listScenarios', {}),
      call<{ profiles: Profile[] }>('demo.getTelemetryProfiles', {}),
    ]);
    if (s.ok) setScenarios(s.data.scenarios);
    if (p.ok) setProfiles(p.data.profiles);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const start = (key: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
  };

  const run = async (s: ScenarioView) => {
    start(s.key);
    const r = await call<{ incidentIds: string[] }>('demo.runScenario', { scenario: s.key });
    setBusy(null);
    if (r.ok) {
      setNotice(
        `Scenario ${s.label} (${s.title}): done. ${r.data.incidentIds.length} incident(s) created or updated. Open Apps → IncidentBridge AI → Incidents to work on it.`,
      );
      void load();
    } else setError(r.error);
  };

  const reset = async () => {
    start('reset');
    setConfirmReset(false);
    const r = await call<ResetResult>('demo.reset', {});
    setBusy(null);
    if (r.ok) {
      setNotice(
        `Demo reset: ${r.data.archived.length} simulated incident(s) archived (closed without restoration), ${r.data.telemetryProfilesReset} telemetry profile(s) set back to Recovering. ${r.data.kept}${
          r.data.failed.length
            ? ` Not archived: ${r.data.failed.map((f) => `${f.incidentId} (${f.reason})`).join('; ')}.`
            : ''
        }`,
      );
      void load();
    } else setError(r.error);
  };

  const setProfile = async (serviceId: string, profile: string) => {
    start(`profile:${serviceId}`);
    const r = await call('demo.setTelemetryProfile', { serviceId, profile });
    setBusy(null);
    if (r.ok) setProfiles((ps) => ps.map((p) => (p.serviceId === serviceId ? { ...p, profile } : p)));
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
        from a real monitoring tool. Severity, correlation, response tasks, approvals and recovery policies
        come from your configuration. A scenario cannot run again while its previous incident is open: finish
        it or reset the demo. Available only in demo mode, for administrators.
      </p>
      {notice && (
        <SectionMessage appearance="success">
          <p>{notice}</p>
        </SectionMessage>
      )}
      {error && <ErrorState error={error} />}
      {scenarios.map((s) => {
        const open = s.lastRun?.open ?? [];
        return (
          <article
            key={s.key}
            style={{ ...card, display: 'grid', gap: 6 }}
            aria-label={`Scenario ${s.label}`}
          >
            <div style={row}>
              <Lozenge>{s.label}</Lozenge>
              <strong>{s.title}</strong>
            </div>
            {s.description && <span>{s.description}</span>}
            {s.expected && s.expected.length > 0 && (
              <div>
                <span style={muted}>Expected outcome</span>
                <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
                  {s.expected.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            {open.length > 0 && (
              <span role="status">
                Previous run still open: {open.join(', ')}. Finish it or reset the demo.
              </span>
            )}
            <div>
              <Button isDisabled={busy !== null || open.length > 0} onClick={() => run(s)}>
                {busy === s.key ? 'Running…' : 'Run scenario'}
              </Button>
            </div>
          </article>
        );
      })}

      {profiles.length > 0 && (
        <article style={{ ...card, display: 'grid', gap: 8 }} aria-labelledby="telemetry-h">
          <Heading size="small" as="h3" id="telemetry-h">
            Simulated telemetry
          </Heading>
          <p style={muted}>
            How the simulated monitoring provider behaves after a mitigation, per service. The recovery engine
            evaluates these samples against the recovery policy exactly as it would evaluate real metrics.
          </p>
          {profiles.map((p) => (
            <label key={p.serviceId} style={row}>
              <span style={{ minWidth: 220 }}>{p.name}</span>
              <select
                style={select}
                value={p.profile}
                disabled={busy !== null}
                onChange={(e) => void setProfile(p.serviceId, e.target.value)}
              >
                {PROFILES.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </article>
      )}

      <article style={{ ...card, display: 'grid', gap: 8 }} aria-labelledby="reset-h">
        <Heading size="small" as="h3" id="reset-h">
          Reset demo
        </Heading>
        <p style={muted}>
          Archives the open incidents created by scenario runs (closed without restoration, so they never
          count as resolved), clears the run guards and sets simulated telemetry back to Recovering. Audit
          records, Jira issues, releases and configuration are kept.
        </p>
        <div style={row}>
          {!confirmReset ? (
            <Button appearance="warning" isDisabled={busy !== null} onClick={() => setConfirmReset(true)}>
              Reset demo…
            </Button>
          ) : (
            <>
              <Button appearance="danger" onClick={() => void reset()}>
                Confirm reset
              </Button>
              <Button appearance="subtle" onClick={() => setConfirmReset(false)}>
                Cancel
              </Button>
            </>
          )}
          {busy === 'reset' && <span role="status">Resetting…</span>}
        </div>
      </article>
    </section>
  );
}
