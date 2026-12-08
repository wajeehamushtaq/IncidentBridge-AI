/** Routes authenticated ingestion events to the owning bounded context. */
import type { IngestionEvent, QaResultEvent } from '../../../contracts/ingestion';
import type { MetricSample } from '../../recovery/domain/monitoring';
import type { IncidentService } from './incident-service';

export interface MetricSampleSink {
  ingestSamples(
    samples: Omit<MetricSample, 'receivedAt'>[],
  ): Promise<{ status: 'accepted' | 'ignored' | 'duplicate'; detail: string }>;
}

export interface MitigationResultSink {
  recordExecutionFromSimulator(e: {
    mitigationId: string;
    outcome: 'SUCCESS' | 'FAILURE';
    summary: string;
  }): Promise<{ status: 'accepted' | 'ignored'; detail: string }>;
}

export interface QaReleaseSink {
  ingestQaResult(
    releaseId: string,
    r: QaResultEvent['data'],
  ): Promise<{ status: 'accepted' | 'ignored'; detail: string }>;
}

export function createIngestionRouter(
  incidents: IncidentService,
  mitigations: MitigationResultSink,
  releases?: QaReleaseSink,
  monitoring?: MetricSampleSink,
) {
  return async (event: IngestionEvent) => {
    if (event.type === 'MetricSample') {
      if (!monitoring)
        return { status: 'ignored' as const, type: event.type, detail: 'Recovery engine not wired.' };
      const r = await monitoring.ingestSamples([
        {
          sampleId: `${event.source}:${event.id}`,
          serviceId: event.data.service,
          observedAt: event.occurredAt,
          metrics: Object.fromEntries(Object.entries(event.data.metrics).filter(([, v]) => v !== undefined)),
          sourceKind: 'SIMULATED',
          provider: event.data.provider,
        },
      ]);
      return { status: r.status, type: event.type, detail: r.detail };
    }
    if (event.type === 'MitigationResult') {
      return { ...(await mitigations.recordExecutionFromSimulator(event.data)), type: event.type };
    }
    if (event.type === 'QaResult') {
      const d = event.data;
      const results = [];
      if (d.incidentId && d.kind === 'REGRESSION')
        results.push(await incidents.ingestQaForIncident(d.incidentId, d));
      if (d.releaseId && releases) results.push(await releases.ingestQaResult(d.releaseId, d));
      const accepted = results.some((r) => r.status === 'accepted');
      return {
        status: accepted ? ('accepted' as const) : ('ignored' as const),
        type: event.type,
        detail: results.map((r) => r.detail).join(' ') || 'Nothing to update.',
      };
    }
    const result = await incidents.ingest(event);
    // A health signal is also a synthetic-check sample for incidents whose recovery policy decides monitoring.
    if (event.type === 'HealthSignal' && monitoring && result.status !== 'duplicate') {
      await monitoring.ingestSamples([
        {
          sampleId: `${event.source}:${event.id}`,
          serviceId: event.data.service,
          observedAt: event.occurredAt,
          metrics: { synthetic_check_pass_pct: event.data.healthy ? 100 : 0 },
          sourceKind: 'SIMULATED',
          provider: 'health-signal',
        },
      ]);
    }
    return result;
  };
}
