/**
 * Recovery Verification Engine panel. Read-only rendering of the server's deterministic decision: the frontend
 * never evaluates thresholds itself (it only shows what the policy engine recorded).
 */
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { useState } from 'react';
import { call, type ErrorDetail } from '../api';
import type {
  IncidentView,
  MetricSample,
  MonitorStatus,
  PolicyCondition,
  RecoveryMonitor as Monitor,
  SampleVerdict,
  ServiceMonitor,
} from '../incident-types';
import { card, muted, row, table, td, th } from '../styles';
import { ErrorState } from './States';

export const MONITOR_LABEL: Record<MonitorStatus, string> = {
  MONITORING: 'MONITORING',
  RECOVERED: 'RECOVERED',
  REGRESSED: 'REGRESSED',
  RECOVERY_FAILED: 'RECOVERY FAILED',
};
export const MONITOR_APPEARANCE = {
  MONITORING: 'inprogress',
  RECOVERED: 'success',
  REGRESSED: 'removed',
  RECOVERY_FAILED: 'removed',
} as const;
const VERDICT_APPEARANCE = {
  HEALTHY: 'success',
  UNHEALTHY: 'moved',
  REGRESSION: 'removed',
  UNKNOWN: 'default',
} as const;

const METRIC_LABEL: Record<string, { label: string; unit: string }> = {
  error_rate_5xx_pct: { label: 'HTTP 5xx error rate', unit: '%' },
  latency_p95_ms: { label: 'Latency p95', unit: ' ms' },
  latency_p99_ms: { label: 'Latency p99', unit: ' ms' },
  cpu_pct: { label: 'CPU utilisation', unit: '%' },
  memory_pct: { label: 'Memory utilisation', unit: '%' },
  queue_lag_seconds: { label: 'Queue lag', unit: ' s' },
  availability_pct: { label: 'Availability', unit: '%' },
  synthetic_check_pass_pct: { label: 'Synthetic health checks passing', unit: '%' },
};
const SYMBOL = { LT: '<', LTE: '≤', GT: '>', GTE: '≥' } as const;
const fmt = (metric: string, v: number | null | undefined) =>
  v === null || v === undefined ? 'missing' : `${v}${METRIC_LABEL[metric]?.unit ?? ''}`;
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString() : '—');

/** Inline SVG trend with the healthy threshold (dashed) and the regression threshold (dotted). */
export function Sparkline({ samples, condition }: { samples: MetricSample[]; condition: PolicyCondition }) {
  const values = samples
    .map((s) => s.metrics[condition.metric])
    .filter((v): v is number => typeof v === 'number');
  const W = 160;
  const H = 36;
  const bounds = [...values, condition.threshold, condition.regressionThreshold ?? condition.threshold];
  const min = Math.min(...bounds);
  const max = Math.max(...bounds);
  const y = (v: number) => H - 3 - ((v - min) / (max - min || 1)) * (H - 6);
  const x = (i: number) => (values.length <= 1 ? W / 2 : (i / (values.length - 1)) * (W - 4) + 2);
  const label = `${METRIC_LABEL[condition.metric]?.label ?? condition.metric}: ${
    values.length === 0
      ? 'no samples yet'
      : `${values.length} samples from ${fmt(condition.metric, values[0])} to ${fmt(condition.metric, values.at(-1))}`
  }; healthy ${SYMBOL[condition.operator]} ${condition.threshold}`;
  return (
    <svg width={W} height={H} role="img" aria-label={label} style={{ display: 'block' }}>
      <line
        x1={0}
        x2={W}
        y1={y(condition.threshold)}
        y2={y(condition.threshold)}
        stroke="var(--ds-border-success, #22A06B)"
        strokeDasharray="4 3"
      />
      {condition.regressionThreshold !== undefined && (
        <line
          x1={0}
          x2={W}
          y1={y(condition.regressionThreshold)}
          y2={y(condition.regressionThreshold)}
          stroke="var(--ds-border-danger, #E2483D)"
          strokeDasharray="1 3"
        />
      )}
      {values.length > 1 && (
        <polyline
          fill="none"
          stroke="var(--ds-icon-brand, #0C66E4)"
          strokeWidth={2}
          points={values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}
        />
      )}
      {values.length > 0 && (
        <circle
          cx={x(values.length - 1)}
          cy={y(values.at(-1) as number)}
          r={3}
          fill="var(--ds-icon-brand, #0C66E4)"
        />
      )}
    </svg>
  );
}

function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  return (
    <div style={{ display: 'grid', gap: 2 }}>
      <span style={muted}>{label}</span>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{
          height: 8,
          borderRadius: 4,
          background: 'var(--ds-background-neutral, #091E420F)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            background:
              pct >= 100
                ? 'var(--ds-background-success-bold, #1F845A)'
                : 'var(--ds-background-brand-bold, #0C66E4)',
          }}
        />
      </div>
    </div>
  );
}

function ServicePanel({ s, monitor, name }: { s: ServiceMonitor; monitor: Monitor; name: string }) {
  const deadline = new Date(
    Date.parse(monitor.startedAt) + s.policy.recoveryTimeoutMinutes * 60_000,
  ).toISOString();
  const latest = new Map((s.latest?.conditions ?? []).map((c) => [c.metric, c]));
  const recent = [...s.samples].slice(-6).reverse();
  return (
    <div style={{ ...card, display: 'grid', gap: 10 }}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <span style={row}>
          <strong>{name}</strong>
          <Lozenge appearance={MONITOR_APPEARANCE[s.status]} isBold>
            {MONITOR_LABEL[s.status]}
          </Lozenge>
        </span>
        <span style={muted}>
          Policy “{s.policy.name}” · deadline {time(deadline)}
          {monitor.restoredAt &&
            ` · watching regressions for ${s.policy.postRestoreWatchMinutes} min after restoration`}
        </span>
      </div>
      {s.status === 'MONITORING' && (
        <div style={{ display: 'grid', gap: 6, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <Progress
            value={s.streak.count}
            max={s.policy.minConsecutiveHealthy}
            label={`Consecutive healthy samples: ${s.streak.count} of ${s.policy.minConsecutiveHealthy}`}
          />
          <Progress
            value={s.streak.spanMinutes}
            max={s.policy.healthyWindowMinutes}
            label={`Healthy window: ${s.streak.spanMinutes} of ${s.policy.healthyWindowMinutes} min`}
          />
        </div>
      )}
      <table style={table}>
        <caption style={{ ...muted, textAlign: 'left' }}>
          Recovery conditions (latest sample {time(s.latest?.observedAt ?? null)})
        </caption>
        <thead>
          <tr>
            <th style={th}>Metric</th>
            <th style={th}>Latest</th>
            <th style={th}>Healthy when</th>
            <th style={th}>Regression at</th>
            <th style={th}>Trend</th>
            <th style={th}>Status</th>
          </tr>
        </thead>
        <tbody>
          {s.policy.conditions.map((c) => {
            const l = latest.get(c.metric);
            const outcome: SampleVerdict = l?.outcome ?? 'UNKNOWN';
            return (
              <tr key={c.metric}>
                <td style={td}>{METRIC_LABEL[c.metric]?.label ?? c.metric}</td>
                <td style={td}>{fmt(c.metric, l?.value)}</td>
                <td style={td}>
                  {SYMBOL[c.operator]} {fmt(c.metric, c.threshold)}
                </td>
                <td style={td}>
                  {c.regressionThreshold === undefined
                    ? '—'
                    : `${SYMBOL[c.operator] === '<' || SYMBOL[c.operator] === '≤' ? '≥' : '≤'} ${fmt(c.metric, c.regressionThreshold)}`}
                </td>
                <td style={td}>
                  <Sparkline samples={s.samples} condition={c} />
                </td>
                <td style={td}>
                  <Lozenge appearance={VERDICT_APPEARANCE[outcome]}>{outcome}</Lozenge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p style={{ margin: 0 }}>{s.reasons.join(' ')}</p>
      {recent.length > 0 && (
        <details>
          <summary>
            Evidence: last {recent.length} of {s.samples.length} samples
          </summary>
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>Observed</th>
                <th style={th}>Received</th>
                <th style={th}>Source</th>
                <th style={th}>Sample</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((x) => (
                <tr key={x.sampleId}>
                  <td style={td}>{new Date(x.observedAt).toLocaleString()}</td>
                  <td style={td}>{new Date(x.receivedAt).toLocaleTimeString()}</td>
                  <td style={td}>
                    <Lozenge appearance={x.sourceKind === 'SIMULATED' ? 'new' : 'default'}>
                      {x.sourceKind === 'SIMULATED' ? 'Simulated' : 'Provider'}
                    </Lozenge>{' '}
                    <span style={muted}>{x.provider}</span>
                  </td>
                  <td style={{ ...td, ...muted }}>{x.sampleId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

export function RecoveryMonitorPanel({
  view,
  onChanged,
}: {
  view: IncidentView;
  onChanged: (v: IncidentView) => void;
}) {
  const monitor = view.incident.recovery?.monitor ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (!monitor) return null;
  const simulated = monitor.services.some((s) => s.samples.some((x) => x.sourceKind === 'SIMULATED'));
  const collect = async () => {
    setBusy(true);
    setError(null);
    const r = await call<{
      result: { accepted: number; duplicates: number; status: MonitorStatus };
      view: IncidentView;
    }>('recovery.collectTelemetry', { incidentId: view.incident.id });
    setBusy(false);
    if (r.ok) {
      setNote(`${r.data.result.accepted} new sample(s), ${r.data.result.duplicates} already recorded.`);
      onChanged(r.data.view);
    } else setError(r.error);
  };
  const decidedServices = monitor.services.filter((s) => s.decidedAt);
  return (
    <section style={{ display: 'grid', gap: 10 }} aria-labelledby="rve-h">
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <span style={row}>
          <Heading size="xsmall" as="h4" id="rve-h">
            Recovery verification engine
          </Heading>
          <Lozenge appearance={MONITOR_APPEARANCE[monitor.status]} isBold>
            {MONITOR_LABEL[monitor.status]}
          </Lozenge>
          {simulated && <Lozenge appearance="new">Simulated telemetry</Lozenge>}
        </span>
        {view.allowedActions.includes('collectTelemetry') && (
          <Button isDisabled={busy} onClick={collect}>
            {busy ? 'Collecting…' : 'Collect telemetry'}
          </Button>
        )}
      </div>
      {error && <ErrorState error={error} />}
      {note && <p style={muted}>{note}</p>}
      <SectionMessage
        appearance={
          monitor.status === 'RECOVERED'
            ? 'success'
            : monitor.status === 'MONITORING'
              ? 'information'
              : 'error'
        }
        title={
          monitor.status === 'RECOVERED'
            ? 'Recovery verified by policy: the incident commander can now confirm restoration'
            : monitor.status === 'MONITORING'
              ? 'Monitoring recovery: restoration stays blocked until the policy is met'
              : monitor.status === 'REGRESSED'
                ? 'Regression detected: recovery verification failed'
                : 'Recovery failed: not healthy before the recovery deadline'
        }
      >
        <p>
          Decided deterministically by the configured recovery policy (configuration v{monitor.configVersion})
          from samples observed after {new Date(monitor.notBefore).toLocaleTimeString()}. AI does not make
          this decision; the incident commander confirms restoration.
          {decidedServices.length > 0 &&
            ` Decision time: ${decidedServices.map((s) => `${s.serviceId} ${time(s.decidedAt)}`).join(', ')}.`}
        </p>
      </SectionMessage>
      {monitor.services.map((s) => (
        <ServicePanel
          key={s.serviceId}
          s={s}
          monitor={monitor}
          name={view.serviceNames[s.serviceId] ?? s.serviceId}
        />
      ))}
      {monitor.unmonitoredServiceIds.length > 0 && (
        <p style={muted}>
          No recovery policy covers: {monitor.unmonitoredServiceIds.join(', ')}. Their health is not evaluated
          by the engine.
        </p>
      )}
      <p style={muted}>
        Last evaluated {new Date(monitor.evaluatedAt).toLocaleString()}. Missing metrics count as UNKNOWN
        (never healthy).
        {simulated &&
          ' Samples labelled Simulated come from the built-in simulator, not from a real monitoring provider.'}
      </p>
    </section>
  );
}
