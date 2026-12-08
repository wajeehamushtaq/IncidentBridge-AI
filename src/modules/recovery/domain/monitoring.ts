/**
 * Recovery Verification Engine: pure, deterministic evaluation of metric samples against a recovery policy
 * (docs/specifications/recovery-verification.md).
 *
 * Decision rules:
 * - A sample is HEALTHY when every policy condition meets its threshold. A missing metric is UNKNOWN (CLAUDE.md
 *   rule 10): it is never healthy and it breaks the healthy streak.
 * - RECOVERED: at least `minConsecutiveHealthy` consecutive HEALTHY samples spanning `healthyWindowMinutes`, with no
 *   gap larger than `maxSampleGapMinutes`, reached before the recovery deadline.
 * - REGRESSED: a metric crosses its regression threshold in `regressionConsecutive` consecutive samples.
 * - RECOVERY_FAILED: not RECOVERED by `startedAt + recoveryTimeoutMinutes`.
 * - While MONITORING the decision is a function of the sorted sample set, so arrival order and duplicates do not
 *   change it. A decision is final, except that RECOVERED becomes REGRESSED on a later regression.
 * AI never calls this module to "declare" recovery; restoration is still confirmed by the incident commander.
 */
import type { MetricOperator, RecoveryMetric, RecoveryPolicy } from '../../../platform/configuration/schema';

/** Simulated telemetry profiles (demo mode only): how the built-in simulator behaves after a mitigation. */
export const TELEMETRY_PROFILES = ['RECOVERING', 'REGRESSING', 'NOT_RECOVERING'] as const;
export type TelemetryProfile = (typeof TELEMETRY_PROFILES)[number];

export const MAX_SAMPLES_PER_SERVICE = 60;
export const MAX_MONITORED_SERVICES = 5;
export const MAX_FUTURE_SKEW_MS = 2 * 60_000;

export interface MetricSample {
  sampleId: string;
  serviceId: string;
  observedAt: string;
  metrics: Partial<Record<RecoveryMetric, number>>;
  /** SIMULATED = built-in simulator or signed simulator events. EXTERNAL = a real monitoring provider adapter. */
  sourceKind: 'SIMULATED' | 'EXTERNAL';
  provider: string;
  receivedAt: string;
}

export type SampleVerdict = 'HEALTHY' | 'UNHEALTHY' | 'REGRESSION' | 'UNKNOWN';
export type MonitorStatus = 'MONITORING' | 'RECOVERED' | 'REGRESSED' | 'RECOVERY_FAILED';

export interface ConditionResult {
  metric: RecoveryMetric;
  operator: MetricOperator;
  threshold: number;
  regressionThreshold: number | null;
  value: number | null;
  outcome: SampleVerdict;
}

export interface SampleEvaluation {
  sampleId: string;
  observedAt: string;
  verdict: SampleVerdict;
  conditions: ConditionResult[];
}

export interface ServiceMonitor {
  serviceId: string;
  /** Snapshot of the policy at verification start: later configuration changes do not move the goalposts. */
  policy: RecoveryPolicy;
  samples: MetricSample[];
  status: MonitorStatus;
  decidedAt: string | null;
  streak: { count: number; since: string | null; spanMinutes: number };
  latest: SampleEvaluation | null;
  reasons: string[];
}

export interface RecoveryMonitor {
  configVersion: number;
  startedAt: string;
  /** Samples observed before this time (mitigation completion) are ignored: they cannot prove recovery. */
  notBefore: string;
  services: ServiceMonitor[];
  unmonitoredServiceIds: string[];
  status: MonitorStatus;
  evaluatedAt: string;
  /** Set when the incident is restored: post-restore regressions are watched until restoredAt + watch window. */
  restoredAt: string | null;
}

const ms = (iso: string) => Date.parse(iso);
const minutes = (a: number, b: number) => Math.round(((b - a) / 60_000) * 10) / 10;

export function meets(op: MetricOperator, value: number, threshold: number): boolean {
  switch (op) {
    case 'LT':
      return value < threshold;
    case 'LTE':
      return value <= threshold;
    case 'GT':
      return value > threshold;
    case 'GTE':
      return value >= threshold;
  }
}

const SYMBOL: Record<MetricOperator, string> = { LT: '<', LTE: '≤', GT: '>', GTE: '≥' };
export const describeCondition = (c: Pick<ConditionResult, 'metric' | 'operator' | 'threshold'>) =>
  `${c.metric} ${SYMBOL[c.operator]} ${c.threshold}`;

export function evaluateSample(policy: RecoveryPolicy, sample: MetricSample): SampleEvaluation {
  const conditions: ConditionResult[] = policy.conditions.map((c) => {
    const raw = sample.metrics[c.metric];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const reg = c.regressionThreshold ?? null;
    const outcome: SampleVerdict =
      value === null
        ? 'UNKNOWN'
        : reg !== null && !meets(c.operator, value, reg)
          ? 'REGRESSION'
          : meets(c.operator, value, c.threshold)
            ? 'HEALTHY'
            : 'UNHEALTHY';
    return {
      metric: c.metric,
      operator: c.operator,
      threshold: c.threshold,
      regressionThreshold: reg,
      value,
      outcome,
    };
  });
  const has = (v: SampleVerdict) => conditions.some((c) => c.outcome === v);
  const verdict: SampleVerdict = has('REGRESSION')
    ? 'REGRESSION'
    : has('UNHEALTHY')
      ? 'UNHEALTHY'
      : has('UNKNOWN')
        ? 'UNKNOWN'
        : 'HEALTHY';
  return { sampleId: sample.sampleId, observedAt: sample.observedAt, verdict, conditions };
}

const sortSamples = (s: MetricSample[]) =>
  [...s].sort((a, b) => ms(a.observedAt) - ms(b.observedAt) || a.sampleId.localeCompare(b.sampleId));

/** Resolves a policy per service and creates the monitor, or null when no incident service has a policy. */
export function planMonitor(
  policies: readonly RecoveryPolicy[],
  serviceIds: readonly string[],
  ctx: { configVersion: number; startedAt: string; notBefore: string },
): RecoveryMonitor | null {
  const fallback = policies.find((p) => p.isDefault);
  const services: ServiceMonitor[] = [];
  const unmonitored: string[] = [];
  for (const serviceId of serviceIds) {
    const policy = policies.find((p) => p.serviceIds.includes(serviceId)) ?? fallback;
    if (!policy || services.length >= MAX_MONITORED_SERVICES) {
      unmonitored.push(serviceId);
      continue;
    }
    services.push({
      serviceId,
      policy: structuredClone(policy),
      samples: [],
      status: 'MONITORING',
      decidedAt: null,
      streak: { count: 0, since: null, spanMinutes: 0 },
      latest: null,
      reasons: [`Waiting for samples (policy '${policy.id}').`],
    });
  }
  if (services.length === 0) return null;
  return {
    configVersion: ctx.configVersion,
    startedAt: ctx.startedAt,
    notBefore: ctx.notBefore,
    services,
    unmonitoredServiceIds: unmonitored,
    status: 'MONITORING',
    evaluatedAt: ctx.startedAt,
    restoredAt: null,
  };
}

export interface AddResult {
  monitor: RecoveryMonitor;
  accepted: string[];
  duplicates: string[];
  /** Ignored with a reason (before notBefore, in the future, unmonitored service, outside the watch window). */
  ignored: { sampleId: string; reason: string }[];
}

/** Adds samples (idempotent by sampleId, any order) and re-evaluates. */
export function addSamples(monitor: RecoveryMonitor, samples: readonly MetricSample[], now: Date): AddResult {
  const accepted: string[] = [];
  const duplicates: string[] = [];
  const ignored: AddResult['ignored'] = [];
  const watchEnd = (s: ServiceMonitor) =>
    monitor.restoredAt ? ms(monitor.restoredAt) + s.policy.postRestoreWatchMinutes * 60_000 : Infinity;
  const services = monitor.services.map((s) => ({ ...s, samples: [...s.samples] }));
  for (const sample of samples) {
    const svc = services.find((s) => s.serviceId === sample.serviceId);
    const t = ms(sample.observedAt);
    if (!svc)
      ignored.push({ sampleId: sample.sampleId, reason: 'No recovery policy monitors this service.' });
    else if (svc.samples.some((x) => x.sampleId === sample.sampleId)) duplicates.push(sample.sampleId);
    else if (!Number.isFinite(t)) ignored.push({ sampleId: sample.sampleId, reason: 'Invalid timestamp.' });
    else if (t < ms(monitor.notBefore))
      ignored.push({ sampleId: sample.sampleId, reason: 'Observed before the mitigation completed.' });
    else if (t > now.getTime() + MAX_FUTURE_SKEW_MS)
      ignored.push({ sampleId: sample.sampleId, reason: 'Observed in the future (clock skew).' });
    else if (monitor.restoredAt && (t < ms(monitor.restoredAt) || t > watchEnd(svc)))
      ignored.push({ sampleId: sample.sampleId, reason: 'Outside the post-restoration watch window.' });
    else if (svc.status === 'REGRESSED' || svc.status === 'RECOVERY_FAILED')
      ignored.push({ sampleId: sample.sampleId, reason: `Monitoring already ended (${svc.status}).` });
    else {
      svc.samples = sortSamples([...svc.samples, sample]).slice(-MAX_SAMPLES_PER_SERVICE);
      accepted.push(sample.sampleId);
    }
  }
  return {
    monitor: evaluateMonitor({ ...monitor, services }, now),
    accepted,
    duplicates,
    ignored,
  };
}

/** Re-evaluates every service (also used by the scheduled sweep to apply timeouts). */
export function evaluateMonitor(monitor: RecoveryMonitor, now: Date): RecoveryMonitor {
  const services = monitor.services.map((s) => evaluateService(s, monitor, now));
  return { ...monitor, services, status: aggregate(services), evaluatedAt: now.toISOString() };
}

export function aggregate(services: readonly Pick<ServiceMonitor, 'status'>[]): MonitorStatus {
  if (services.some((s) => s.status === 'REGRESSED')) return 'REGRESSED';
  if (services.some((s) => s.status === 'RECOVERY_FAILED')) return 'RECOVERY_FAILED';
  if (services.length > 0 && services.every((s) => s.status === 'RECOVERED')) return 'RECOVERED';
  return 'MONITORING';
}

function evaluateService(s: ServiceMonitor, m: RecoveryMonitor, now: Date): ServiceMonitor {
  if (s.status === 'REGRESSED' || s.status === 'RECOVERY_FAILED') return s; // final for this round
  const p = s.policy;
  const deadline = ms(m.startedAt) + p.recoveryTimeoutMinutes * 60_000;
  const evals = s.samples.map((x) => evaluateSample(p, x));
  const latest = evals.at(-1) ?? null;
  // Once RECOVERED, only samples after the decision are scanned (for regression).
  const from = s.status === 'RECOVERED' && s.decidedAt ? ms(s.decidedAt) : -Infinity;
  let status: MonitorStatus = s.status;
  let decidedAt = s.decidedAt;
  let reasons = s.reasons;
  let count = 0;
  let since: number | null = null;
  let prev: number | null = null;
  let run: SampleEvaluation[] = [];

  for (const e of evals) {
    const t = ms(e.observedAt);
    if (t <= from) continue;
    if (prev !== null && t - prev > p.maxSampleGapMinutes * 60_000) {
      count = 0;
      since = null;
      run = [];
    }
    prev = t;
    if (e.verdict === 'REGRESSION') {
      run.push(e);
      count = 0;
      since = null;
      if (run.length >= p.regressionConsecutive) {
        const crossed = run
          .flatMap((r) => r.conditions.filter((c) => c.outcome === 'REGRESSION'))
          .map((c) => `${c.metric} ${c.value} crossed regression threshold ${c.regressionThreshold}`);
        return {
          ...s,
          status: 'REGRESSED',
          decidedAt: e.observedAt,
          streak: { count: 0, since: null, spanMinutes: 0 },
          latest,
          reasons: [
            `Regression: ${[...new Set(crossed)].join('; ')} in ${run.length} consecutive sample(s) (${run
              .map((r) => r.observedAt)
              .join(', ')}).`,
          ],
        };
      }
      continue;
    }
    run = [];
    if (e.verdict !== 'HEALTHY') {
      count = 0;
      since = null;
      continue;
    }
    if (count === 0) since = t;
    count += 1;
    if (
      status === 'MONITORING' &&
      since !== null &&
      count >= p.minConsecutiveHealthy &&
      t - since >= p.healthyWindowMinutes * 60_000 &&
      t <= deadline
    ) {
      status = 'RECOVERED';
      decidedAt = e.observedAt;
      reasons = [
        `Recovered under policy '${p.id}': ${count} consecutive healthy samples from ${new Date(since).toISOString()} to ${e.observedAt} (${minutes(since, t)} min ≥ ${p.healthyWindowMinutes} min window, ≥ ${p.minConsecutiveHealthy} samples). Conditions: ${p.conditions.map(describeCondition).join(', ')}.`,
      ];
    }
  }

  const streak = {
    count,
    since: since === null ? null : new Date(since).toISOString(),
    spanMinutes: since === null || prev === null ? 0 : minutes(since, prev),
  };
  if (status === 'RECOVERED') return { ...s, status, decidedAt, streak, latest, reasons };
  if (now.getTime() > deadline) {
    return {
      ...s,
      status: 'RECOVERY_FAILED',
      decidedAt: new Date(deadline).toISOString(),
      streak,
      latest,
      reasons: [
        `Not recovered within ${p.recoveryTimeoutMinutes} min (deadline ${new Date(deadline).toISOString()}). Best healthy streak at the end: ${count}/${p.minConsecutiveHealthy} samples, ${streak.spanMinutes}/${p.healthyWindowMinutes} min.`,
      ],
    };
  }
  const failing = (latest?.conditions ?? [])
    .filter((c) => c.outcome !== 'HEALTHY')
    .map((c) =>
      c.outcome === 'UNKNOWN'
        ? `${c.metric} missing (UNKNOWN)`
        : `${c.metric} ${c.value} (needs ${describeCondition(c).replace(`${c.metric} `, '')})`,
    );
  return {
    ...s,
    status: 'MONITORING',
    decidedAt: null,
    streak,
    latest,
    reasons: [
      evals.length === 0
        ? `Waiting for samples (policy '${p.id}').`
        : `${count}/${p.minConsecutiveHealthy} consecutive healthy samples, ${streak.spanMinutes}/${p.healthyWindowMinutes} min.${failing.length ? ` Failing now: ${failing.join(', ')}.` : ''}`,
    ],
  };
}

/** Marks the monitor as restored: from now on only post-restoration regressions matter. */
export function markRestored(monitor: RecoveryMonitor, restoredAt: Date): RecoveryMonitor {
  return {
    ...monitor,
    restoredAt: restoredAt.toISOString(),
    services: monitor.services.map((s) =>
      s.status === 'RECOVERED' ? { ...s, decidedAt: restoredAt.toISOString() } : s,
    ),
  };
}

/** One-line explanation of the aggregate decision, for evidence, audit reasons and the UI. */
export function explainMonitor(m: RecoveryMonitor): string[] {
  return [
    `Recovery monitor ${m.status} (config v${m.configVersion}, samples after ${m.notBefore}).`,
    ...m.services.map((s) => `${s.serviceId} [${s.status}]: ${s.reasons.join(' ')}`),
    ...(m.unmonitoredServiceIds.length
      ? [`Not monitored by a policy: ${m.unmonitoredServiceIds.join(', ')}.`]
      : []),
  ];
}
