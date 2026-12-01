/**
 * Reliability history per service, stored under `history:service:{serviceId}` in KVS.
 * Phase 2 reads it, and the demo seed writes it. IncidentMemory (Phase 5) will write it when postmortems
 * are published, which closes the release-to-incident-to-release loop.
 */
import type { KeyValueStore } from '../../../shared/ports';
import type { ReliabilityHistory } from '../../release/application/ports';
import type { HistoricalIncident, HistoryContext, PreventionActionSummary } from '../domain/risk-engine';

export interface ServiceHistory {
  incidents: HistoricalIncident[];
  preventionActions: PreventionActionSummary[];
}

export const historyKey = (serviceId: string) => `history:service:${serviceId}`;
const MAX_INCIDENTS_PER_SERVICE = 100;

export class KvReliabilityHistory implements ReliabilityHistory {
  constructor(private readonly kv: KeyValueStore) {}

  async forServices(serviceIds: string[]): Promise<HistoryContext> {
    const records = await Promise.all(serviceIds.map((s) => this.kv.get<ServiceHistory>(historyKey(s))));
    const incidents = new Map<string, HistoricalIncident>();
    const actions = new Map<string, PreventionActionSummary>();
    for (const r of records) {
      for (const i of r?.incidents ?? []) incidents.set(i.id, i);
      for (const p of r?.preventionActions ?? []) actions.set(p.id, p);
    }
    return {
      status: 'AVAILABLE',
      incidents: [...incidents.values()],
      preventionActions: [...actions.values()],
    };
  }

  /** Upserts by id and keeps the newest incidents within the size bound. */
  async record(serviceId: string, update: Partial<ServiceHistory>): Promise<void> {
    const current = (await this.kv.get<ServiceHistory>(historyKey(serviceId))) ?? {
      incidents: [],
      preventionActions: [],
    };
    const merge = <T extends { id: string }>(a: T[], b: T[] = []) => [
      ...new Map([...a, ...b].map((x) => [x.id, x])).values(),
    ];
    const incidents = merge(current.incidents, update.incidents)
      .sort((x, y) => y.occurredAt.localeCompare(x.occurredAt))
      .slice(0, MAX_INCIDENTS_PER_SERVICE);
    await this.kv.set(historyKey(serviceId), {
      incidents,
      preventionActions: merge(current.preventionActions, update.preventionActions),
    });
  }
}
