import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { call, type ErrorDetail } from '../api';
import { ErrorState, Loading } from '../components/States';
import { card, muted, row, select, table, td, th } from '../styles';

/** Mirrors src/modules/reporting/domain/metrics.ts (ReliabilityReport). */
export interface Metric {
  value: number | null;
  unit: 'minutes' | 'percent' | 'count';
  n: number;
  definition: string;
}
export interface DashboardView {
  filters: unknown;
  dataOrigin: {
    simulatedIncidents: number;
    otherIncidents: number;
    containsSimulatedData: boolean;
    note: string;
  };
  truncated: boolean;
  incidents: {
    total: number;
    open: number;
    bySeverity: Record<'P1' | 'P2' | 'P3' | 'P4', number>;
    p1p2: number;
    archivedByDemoReset: number;
  };
  mtta: Metric;
  mttr: Metric;
  affectedServices: { serviceId: string; name: string; incidents: number }[];
  changeFailureRate: Metric;
  deploymentsWithSuspectedCause: number;
  releasesBlockedByPolicy: {
    blocked: number;
    assessed: number;
    rate: Metric;
    topBlockingGates: { gateId: string; count: number }[];
  };
  recoverySuccessRate: Metric;
  reopenedAfterRegression: { count: number; reopenedTotal: number; definition: string };
  crossTeam: {
    tasks: number;
    teamsPerIncident: Metric;
    timeToAcknowledge: Metric;
    byTeam: { teamId: string; tasks: number; acknowledged: number; done: number }[];
  };
  generatedAt: string;
  configVersion: number;
  options: { services: { id: string; name: string }[]; teams: { id: string; name: string }[] };
}

const SEVERITIES = ['P1', 'P2', 'P3', 'P4'] as const;
const day = (d: Date) => d.toISOString().slice(0, 10);

export function formatMetric(m: Metric): string {
  if (m.value === null) return 'Unknown';
  if (m.unit === 'percent') return `${m.value}%`;
  if (m.unit === 'minutes')
    return m.value >= 120 ? `${Math.round((m.value / 60) * 10) / 10} h` : `${m.value} min`;
  return String(m.value);
}

const tiles: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
  gap: 12,
};
const big: CSSProperties = { fontSize: 24, fontWeight: 650, lineHeight: 1.2 };

function Tile({ label, metric, extra }: { label: string; metric?: Metric; extra?: string }) {
  return (
    <div style={{ ...card, display: 'grid', gap: 4 }}>
      <span style={muted}>{label}</span>
      <span style={big}>{metric ? formatMetric(metric) : extra}</span>
      {metric && (
        <>
          <span style={muted}>n = {metric.n}</span>
          <details>
            <summary style={muted}>Definition</summary>
            <span style={{ fontSize: 12 }}>{metric.definition}</span>
          </details>
        </>
      )}
      {metric && extra && <span style={muted}>{extra}</span>}
    </div>
  );
}

export function Dashboard({ now = () => new Date() }: { now?: () => Date }) {
  const [from, setFrom] = useState(() => day(new Date(now().getTime() - 29 * 86_400_000)));
  const [to, setTo] = useState(() => day(now()));
  const [severities, setSeverities] = useState<string[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [teamId, setTeamId] = useState('');
  const [environment, setEnvironment] = useState('');
  const [origin, setOrigin] = useState('ALL');
  const [data, setData] = useState<DashboardView | null>(null);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const r = await call<DashboardView>('dashboard.get', {
      from,
      to,
      severities,
      serviceId: serviceId || null,
      teamId: teamId || null,
      environment: environment || null,
      origin,
    });
    setLoading(false);
    if (r.ok) setData(r.data);
    else setError(r.error);
  }, [from, to, severities, serviceId, teamId, environment, origin]);

  useEffect(() => {
    void load();
    // Load once on mount; filters apply on "Apply".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleSeverity = (s: string) =>
    setSeverities((xs) => (xs.includes(s) ? xs.filter((x) => x !== s) : [...xs, s]));

  return (
    <section style={{ display: 'grid', gap: 16 }} aria-labelledby="dash-h">
      <div style={row}>
        <Heading size="medium" as="h2" id="dash-h">
          Reliability impact
        </Heading>
        {data?.dataOrigin.containsSimulatedData && (
          <Lozenge appearance="moved">Includes simulated data</Lozenge>
        )}
      </div>
      <p style={muted}>
        Computed from the incidents, releases, deployments and Jira response tasks recorded in IncidentBridge.
        No targets or baselines are assumed: a metric without data shows Unknown.
      </p>

      <form
        aria-label="Dashboard filters"
        style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={muted}>From</span>
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} style={select} />
        </label>
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={muted}>To</span>
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} style={select} />
        </label>
        <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: 4 }}>
          <legend style={muted}>Severity</legend>
          <div style={row}>
            {SEVERITIES.map((s) => (
              <label key={s} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <input type="checkbox" checked={severities.includes(s)} onChange={() => toggleSeverity(s)} />
                {s}
              </label>
            ))}
          </div>
        </fieldset>
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={muted}>Service</span>
          <select value={serviceId} onChange={(e) => setServiceId(e.target.value)} style={select}>
            <option value="">All services</option>
            {data?.options.services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={muted}>Team</span>
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)} style={select}>
            <option value="">All teams</option>
            {data?.options.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={muted}>Environment (deployments)</span>
          <select value={environment} onChange={(e) => setEnvironment(e.target.value)} style={select}>
            <option value="">All environments</option>
            <option value="production">Production</option>
            <option value="staging">Staging</option>
            <option value="development">Development</option>
          </select>
        </label>
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={muted}>Data origin</span>
          <select value={origin} onChange={(e) => setOrigin(e.target.value)} style={select}>
            <option value="ALL">All data</option>
            <option value="SIMULATED">Simulated only</option>
            <option value="NOT_SIMULATED">Exclude simulated</option>
          </select>
        </label>
        <Button type="submit" appearance="primary" isDisabled={loading}>
          Apply
        </Button>
      </form>

      {error && <ErrorState error={error} />}
      {loading && !data && <Loading label="Computing metrics…" />}
      {data && (
        <>
          {data.dataOrigin.containsSimulatedData && (
            <SectionMessage appearance="information" title="Simulated data">
              <p>
                {data.dataOrigin.simulatedIncidents} of {data.incidents.total} incident(s) in this view are
                simulated. {data.dataOrigin.note}
              </p>
            </SectionMessage>
          )}
          {data.truncated && (
            <SectionMessage appearance="warning" title="Partial data">
              <p>
                More records exist than the dashboard reads at once. Narrow the date range for complete
                numbers.
              </p>
            </SectionMessage>
          )}

          <div style={tiles}>
            <Tile label="Incidents" extra={`${data.incidents.total} (${data.incidents.open} open)`} />
            <Tile
              label="P1 / P2"
              extra={`${data.incidents.bySeverity.P1} / ${data.incidents.bySeverity.P2}`}
            />
            <Tile label="MTTA" metric={data.mtta} />
            <Tile label="MTTR" metric={data.mttr} />
            <Tile
              label="Change failure rate"
              metric={data.changeFailureRate}
              extra={`${data.deploymentsWithSuspectedCause} more with a suspected (unconfirmed) cause`}
            />
            <Tile
              label="Releases blocked by policy"
              metric={data.releasesBlockedByPolicy.rate}
              extra={`${data.releasesBlockedByPolicy.blocked} of ${data.releasesBlockedByPolicy.assessed} assessed`}
            />
            <Tile label="Recovery success rate" metric={data.recoverySuccessRate} />
            <Tile
              label="Reopened after regression"
              extra={`${data.reopenedAfterRegression.count} (${data.reopenedAfterRegression.reopenedTotal} reopened in total)`}
            />
            <Tile label="Teams per incident" metric={data.crossTeam.teamsPerIncident} />
            <Tile label="Task time to acknowledge" metric={data.crossTeam.timeToAcknowledge} />
          </div>

          <div
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}
          >
            <article style={card} aria-labelledby="svc-h">
              <Heading size="small" as="h3" id="svc-h">
                Affected services
              </Heading>
              {data.affectedServices.length === 0 ? (
                <p style={muted}>No incidents in this view.</p>
              ) : (
                <table style={table}>
                  <thead>
                    <tr>
                      <th style={th}>Service</th>
                      <th style={th}>Incidents</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.affectedServices.map((s) => (
                      <tr key={s.serviceId}>
                        <td style={td}>{s.name}</td>
                        <td style={td}>{s.incidents}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </article>
            <article style={card} aria-labelledby="gates-h">
              <Heading size="small" as="h3" id="gates-h">
                Gates that blocked releases
              </Heading>
              {data.releasesBlockedByPolicy.topBlockingGates.length === 0 ? (
                <p style={muted}>No release was blocked in this view.</p>
              ) : (
                <table style={table}>
                  <thead>
                    <tr>
                      <th style={th}>Gate</th>
                      <th style={th}>Releases</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.releasesBlockedByPolicy.topBlockingGates.map((g) => (
                      <tr key={g.gateId}>
                        <td style={td}>{g.gateId}</td>
                        <td style={td}>{g.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </article>
            <article style={card} aria-labelledby="teams-h">
              <Heading size="small" as="h3" id="teams-h">
                Cross-team response (Jira tasks)
              </Heading>
              {data.crossTeam.byTeam.length === 0 ? (
                <p style={muted}>No response tasks in this view.</p>
              ) : (
                <table style={table}>
                  <thead>
                    <tr>
                      <th style={th}>Team</th>
                      <th style={th}>Tasks</th>
                      <th style={th}>Acknowledged</th>
                      <th style={th}>Done</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.crossTeam.byTeam.map((t) => (
                      <tr key={t.teamId}>
                        <td style={td}>
                          {data.options.teams.find((x) => x.id === t.teamId)?.name ?? t.teamId}
                        </td>
                        <td style={td}>{t.tasks}</td>
                        <td style={td}>{t.acknowledged}</td>
                        <td style={td}>{t.done}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </article>
          </div>
          <p style={muted}>
            Generated {new Date(data.generatedAt).toLocaleString()} with configuration v{data.configVersion}.
            {data.incidents.archivedByDemoReset > 0 &&
              ` ${data.incidents.archivedByDemoReset} incident(s) were archived by a demo reset and are not counted as resolved.`}
          </p>
        </>
      )}
    </section>
  );
}
