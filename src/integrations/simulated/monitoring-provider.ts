/**
 * SIMULATED monitoring provider (demo mode only). Deterministic: the same (service, profile, anchor, minute) always
 * yields the same sample, so repeated collections are idempotent (same sampleId) and tests are reproducible.
 * It is a labelled stand-in for a real provider, never presented as real telemetry.
 */
import type { MetricQuery, MonitoringProvider } from '../../modules/recovery/application/ports';
import {
  TELEMETRY_PROFILES,
  type MetricSample,
  type TelemetryProfile,
} from '../../modules/recovery/domain/monitoring';
import type { RecoveryMetric } from '../../platform/configuration/schema';

export { TELEMETRY_PROFILES, type TelemetryProfile };
export const TELEMETRY_PROFILE_KEY = (serviceId: string) => `demo:telemetry:${serviceId}`;
const MAX_SAMPLES_PER_COLLECT = 60;
const STEP_MS = 60_000;

/** Deterministic pseudo-random value in [0, 1) from a string (FNV-1a). */
export function unit(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x1_0000_0000;
}

type Shape = 'HEALTHY' | 'DEGRADED' | 'REGRESSION';

function shapeAt(profile: TelemetryProfile, minute: number): Shape {
  switch (profile) {
    case 'RECOVERING':
      return minute < 1 ? 'DEGRADED' : 'HEALTHY';
    case 'REGRESSING':
      return minute < 2 ? 'HEALTHY' : 'REGRESSION';
    case 'NOT_RECOVERING':
      return 'DEGRADED';
  }
}

export function simulatedMetrics(
  serviceId: string,
  shape: Shape,
  minute: number,
): Record<RecoveryMetric, number> {
  const j = (k: string) => unit(`${serviceId}:${minute}:${k}`);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  switch (shape) {
    case 'HEALTHY':
      return {
        error_rate_5xx_pct: r1(0.2 + j('e') * 0.5),
        latency_p95_ms: Math.round(170 + j('p95') * 80),
        latency_p99_ms: Math.round(320 + j('p99') * 120),
        cpu_pct: r1(35 + j('cpu') * 15),
        memory_pct: r1(55 + j('mem') * 10),
        queue_lag_seconds: r1(0.5 + j('q') * 1.5),
        availability_pct: r1(99.9 + j('a') * 0.09),
        synthetic_check_pass_pct: 100,
      };
    case 'DEGRADED':
      return {
        error_rate_5xx_pct: r1(2.2 + j('e') * 1.5),
        latency_p95_ms: Math.round(420 + j('p95') * 150),
        latency_p99_ms: Math.round(900 + j('p99') * 300),
        cpu_pct: r1(78 + j('cpu') * 10),
        memory_pct: r1(70 + j('mem') * 8),
        queue_lag_seconds: r1(20 + j('q') * 20),
        availability_pct: r1(98.5 + j('a') * 0.8),
        synthetic_check_pass_pct: 80,
      };
    case 'REGRESSION':
      return {
        error_rate_5xx_pct: r1(8 + j('e') * 4),
        latency_p95_ms: Math.round(900 + j('p95') * 400),
        latency_p99_ms: Math.round(2000 + j('p99') * 800),
        cpu_pct: r1(92 + j('cpu') * 6),
        memory_pct: r1(85 + j('mem') * 8),
        queue_lag_seconds: r1(90 + j('q') * 60),
        availability_pct: r1(94 + j('a') * 2),
        synthetic_check_pass_pct: 40,
      };
  }
}

export class SimulatedMonitoringProvider implements MonitoringProvider {
  readonly id = 'incidentbridge-simulator';
  readonly kind = 'SIMULATED' as const;

  constructor(private readonly profileOf: (serviceId: string) => Promise<TelemetryProfile>) {}

  async collect(q: MetricQuery): Promise<Omit<MetricSample, 'receivedAt'>[]> {
    const profile = await this.profileOf(q.serviceId);
    const anchor = q.anchor.getTime();
    const first = Math.max(0, Math.ceil((q.from.getTime() - anchor) / STEP_MS));
    const last = Math.floor((q.to.getTime() - anchor) / STEP_MS);
    const out: Omit<MetricSample, 'receivedAt'>[] = [];
    for (let k = Math.max(first, last - MAX_SAMPLES_PER_COLLECT + 1); k <= last; k += 1) {
      out.push({
        sampleId: `sim:${q.serviceId}:${anchor}:${k}`,
        serviceId: q.serviceId,
        observedAt: new Date(anchor + k * STEP_MS).toISOString(),
        metrics: simulatedMetrics(q.serviceId, shapeAt(profile, k), k),
        sourceKind: 'SIMULATED',
        provider: this.id,
      });
    }
    return out;
  }
}
