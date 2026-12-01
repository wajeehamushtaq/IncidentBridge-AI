/** Routes authenticated ingestion events to the owning bounded context. */
import type { IngestionEvent, QaResultEvent } from '../../../contracts/ingestion';
import type { IncidentService } from './incident-service';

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
) {
  return async (event: IngestionEvent) => {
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
    return incidents.ingest(event);
  };
}
