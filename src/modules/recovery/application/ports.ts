/**
 * Monitoring provider port (Recovery Verification Engine). Provider-independent: an adapter maps a provider's
 * metrics (Datadog, Prometheus, CloudWatch, ...) onto RECOVERY_METRICS. Only the SIMULATED provider ships today;
 * real providers are **Planned** and need credentials stored as encrypted Forge variables.
 */
import type { MetricSample } from '../domain/monitoring';

export interface MetricQuery {
  serviceId: string;
  /** Inclusive range of observation times to return. */
  from: Date;
  to: Date;
  /** Start of the recovery round (mitigation completion). Simulators align their series to it. */
  anchor: Date;
}

export interface MonitoringProvider {
  readonly id: string;
  /** SIMULATED data is always labelled as such in the UI, evidence, audit and agent answers. */
  readonly kind: MetricSample['sourceKind'];
  collect(q: MetricQuery): Promise<Omit<MetricSample, 'receivedAt'>[]>;
}
