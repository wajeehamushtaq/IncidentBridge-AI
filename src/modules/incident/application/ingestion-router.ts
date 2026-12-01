/** Routes authenticated ingestion events to the owning bounded context. */
import type { IngestionEvent } from '../../../contracts/ingestion';
import type { IncidentService } from './incident-service';

export interface MitigationResultSink {
  recordExecutionFromSimulator(e: {
    mitigationId: string;
    outcome: 'SUCCESS' | 'FAILURE';
    summary: string;
  }): Promise<{ status: 'accepted' | 'ignored'; detail: string }>;
}

export function createIngestionRouter(incidents: IncidentService, mitigations: MitigationResultSink) {
  return async (event: IngestionEvent) => {
    if (event.type === 'MitigationResult') {
      return { ...(await mitigations.recordExecutionFromSimulator(event.data)), type: event.type };
    }
    return incidents.ingest(event);
  };
}
