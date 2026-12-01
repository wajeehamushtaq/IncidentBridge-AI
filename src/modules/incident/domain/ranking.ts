/**
 * Deterministic evidence ranking (FR-B8): rank = recency x relevance x sourceReliability.
 * Ties: observedAt descending, then id.
 */
import type { ServiceConfig } from '../../../platform/configuration/schema';
import { dependenciesOf } from './severity';
import type { IncidentEvidence } from './types';

const RELIABILITY: Record<IncidentEvidence['source'], number> = { SIMULATOR: 0.9, JIRA: 0.7, USER: 0.6 };
const FULL_RECENCY_MIN = 15;
const FLOOR_MIN = 360;
const FLOOR = 0.2;

export interface RankContext {
  serviceIds: readonly string[];
  affectedServiceIds: readonly string[];
  detectedAt: string;
  services: readonly ServiceConfig[];
}

export type RankedEvidence = IncidentEvidence & { rank: number };

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function rankEvidence(evidence: readonly IncidentEvidence[], ctx: RankContext): RankedEvidence[] {
  const deps = dependenciesOf(ctx.services, ctx.serviceIds);
  const t0 = Date.parse(ctx.detectedAt);
  return evidence
    .map((e) => {
      const minutes = Math.abs(Date.parse(e.observedAt) - t0) / 60_000;
      const recency =
        minutes <= FULL_RECENCY_MIN
          ? 1
          : minutes >= FLOOR_MIN
            ? FLOOR
            : 1 - (1 - FLOOR) * ((minutes - FULL_RECENCY_MIN) / (FLOOR_MIN - FULL_RECENCY_MIN));
      const relevance =
        e.serviceId && ctx.serviceIds.includes(e.serviceId)
          ? 1
          : e.serviceId && (ctx.affectedServiceIds.includes(e.serviceId) || deps.has(e.serviceId))
            ? 0.6
            : 0.3;
      const reliability = e.kind === 'QA_RESULT' ? 0.9 : RELIABILITY[e.source];
      return { ...e, rank: round3(recency * relevance * reliability) };
    })
    .sort((a, b) => b.rank - a.rank || b.observedAt.localeCompare(a.observedAt) || a.id.localeCompare(b.id));
}
