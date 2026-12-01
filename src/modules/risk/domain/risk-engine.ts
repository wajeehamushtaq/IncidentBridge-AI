/**
 * Deterministic, explainable release risk model v1 (docs/specifications/release-guard.md).
 * Pure function: identical input gives identical output. No I/O and no clock reads (`now` is an input).
 */
import type { OrganizationConfiguration, RiskFactorKey } from '../../../platform/configuration/schema';
import { evaluateGates, isBlocking, type GateResult } from '../../../platform/policy/gates';
import type { ChangeProfile, ReleaseEvidence } from '../../release/domain/types';

export const RECURRENCE_WINDOW_DAYS = 180;
export type RiskBand = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface HistoricalIncident {
  id: string;
  title: string;
  serviceIds: string[];
  tags: string[];
  occurredAt: string;
  severity: string;
}
export interface PreventionActionSummary {
  id: string;
  title: string;
  serviceId: string;
  status: 'OPEN' | 'DONE';
}
export type HistoryContext =
  | { status: 'AVAILABLE'; incidents: HistoricalIncident[]; preventionActions: PreventionActionSummary[] }
  | { status: 'UNAVAILABLE' };

export interface RiskInput {
  release: {
    serviceIds: string[];
    tags: string[];
    changeProfile: ChangeProfile;
    plannedStart: string | null;
    evidence: ReleaseEvidence[];
  };
  config: OrganizationConfiguration;
  configVersion: number;
  history: HistoryContext;
  now: Date;
}

export interface RiskFactor {
  key: RiskFactorKey;
  weight: number;
  status: 'KNOWN' | 'UNKNOWN';
  /** 0..1 when KNOWN, null when UNKNOWN. */
  value: number | null;
  contribution: number;
  explanation: string;
  evidenceRefs: string[];
}

export interface RiskAssessment {
  score: number;
  band: RiskBand;
  decision: 'ELIGIBLE' | 'BLOCKED';
  blockingReasons: string[];
  factors: RiskFactor[];
  gateResults: GateResult[];
  historicalWarnings: { incidentId: string; title: string; occurredAt: string; reason: string }[];
  missingEvidence: { factor: RiskFactorKey | 'gate'; ref: string; resolution: string }[];
  configVersion: number;
  computedAt: string;
}

type Measured =
  { value: number; explanation: string; evidenceRefs?: string[] } | { unknown: string; resolution: string };

const round1 = (n: number) => Math.round(n * 10) / 10;

export function bandFor(score: number, bands: { medium: number; high: number; critical: number }): RiskBand {
  if (score >= bands.critical) return 'CRITICAL';
  if (score >= bands.high) return 'HIGH';
  if (score >= bands.medium) return 'MEDIUM';
  return 'LOW';
}

function latestBySuite(evidence: ReleaseEvidence[]): Map<string, ReleaseEvidence> {
  const out = new Map<string, ReleaseEvidence>();
  for (const e of evidence.filter((x) => x.kind === 'QA_RESULT' && x.outcome !== 'INFO')) {
    const suite = e.suiteId ?? '*';
    const prev = out.get(suite);
    if (!prev || prev.submittedAt <= e.submittedAt) out.set(suite, e);
  }
  return out;
}

function transitiveDependents(
  services: OrganizationConfiguration['services'],
  targets: string[],
): Set<string> {
  const result = new Set<string>();
  const queue = [...targets];
  while (queue.length > 0) {
    const t = queue.shift() as string;
    for (const s of services) {
      if (s.dependsOn.includes(t) && !result.has(s.id) && !targets.includes(s.id)) {
        result.add(s.id);
        queue.push(s.id);
      }
    }
  }
  return result;
}

function matchingIncidents(input: RiskInput): HistoricalIncident[] {
  if (input.history.status !== 'AVAILABLE') return [];
  const cutoff = input.now.getTime() - RECURRENCE_WINDOW_DAYS * 86_400_000;
  const { serviceIds, tags } = input.release;
  return input.history.incidents
    .filter(
      (i) =>
        Date.parse(i.occurredAt) >= cutoff &&
        i.serviceIds.some((s) => serviceIds.includes(s)) &&
        i.tags.some((t) => tags.includes(t)),
    )
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
}

function openPrevention(input: RiskInput): PreventionActionSummary[] {
  if (input.history.status !== 'AVAILABLE') return [];
  return input.history.preventionActions
    .filter((p) => p.status === 'OPEN' && input.release.serviceIds.includes(p.serviceId))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function measure(key: RiskFactorKey, input: RiskInput): Measured {
  const { release, config } = input;
  const cp = release.changeProfile;
  switch (key) {
    case 'change_complexity': {
      if (cp.complexity === 'UNKNOWN') {
        return {
          unknown: 'Unknown: change complexity was not assessed.',
          resolution: 'Set the change complexity.',
        };
      }
      const v = { LOW: 0.2, MEDIUM: 0.5, HIGH: 1 }[cp.complexity];
      return { value: v, explanation: `Change complexity declared as ${cp.complexity}.` };
    }
    case 'qa_coverage': {
      const latest = latestBySuite(release.evidence);
      if (latest.size === 0) {
        return {
          unknown: 'Unknown: no QA evidence has been provided.',
          resolution: 'Attach QA test results.',
        };
      }
      const required = cp.requiredQaSuites;
      if (required.length === 0) {
        const passed = [...latest.values()].filter((e) => e.outcome === 'PASSED');
        return {
          value: passed.length > 0 ? 0 : 1,
          explanation: passed.length > 0 ? 'Passing QA results provided.' : 'All QA results failed.',
          evidenceRefs: [...latest.values()].map((e) => e.id),
        };
      }
      const missing = required.filter((s) => latest.get(s)?.outcome !== 'PASSED');
      return {
        value: missing.length / required.length,
        explanation:
          missing.length === 0
            ? `All ${required.length} required QA suite(s) passed.`
            : `Required QA suites without a passing latest result: ${missing.join(', ')}.`,
        evidenceRefs: required.flatMap((s) => {
          const e = latest.get(s);
          return e ? [e.id] : [];
        }),
      };
    }
    case 'historical_recurrence': {
      if (input.history.status !== 'AVAILABLE') {
        return {
          unknown: 'Unknown: incident history is unavailable.',
          resolution: 'Retry when history is reachable.',
        };
      }
      const incidents = matchingIncidents(input);
      const open = openPrevention(input);
      const value = Math.min(1, 0.5 * incidents.length + 0.25 * open.length);
      return {
        value,
        explanation:
          incidents.length === 0 && open.length === 0
            ? `No related incidents in the last ${RECURRENCE_WINDOW_DAYS} days and no open prevention actions.`
            : `${incidents.length} related incident(s) in the last ${RECURRENCE_WINDOW_DAYS} days; ${open.length} open prevention action(s).`,
        evidenceRefs: [...incidents.map((i) => i.id), ...open.map((p) => p.id)],
      };
    }
    case 'db_migration': {
      if (cp.hasDbMigration === null) {
        return {
          unknown: 'Unknown: the release does not say whether it changes the database.',
          resolution: 'Declare whether the release includes a database migration.',
        };
      }
      if (!cp.hasDbMigration) return { value: 0, explanation: 'No database migration.' };
      return cp.dbMigrationReversible === true
        ? { value: 0.5, explanation: 'Reversible database migration.' }
        : { value: 1, explanation: 'Database migration that is irreversible or not confirmed reversible.' };
    }
    case 'dependency_impact': {
      const registry = new Set(config.services.map((s) => s.id));
      const unknown = release.serviceIds.filter((s) => !registry.has(s));
      if (unknown.length > 0 || release.serviceIds.length === 0) {
        return {
          unknown: `Unknown: services not in the registry: ${unknown.join(', ') || 'none selected'}.`,
          resolution: 'Register the services in the administration settings.',
        };
      }
      const others = config.services.length - release.serviceIds.length;
      const dependents = transitiveDependents(config.services, release.serviceIds);
      const value = others <= 0 ? 0 : dependents.size / others;
      return {
        value: round1(value * 100) / 100,
        explanation:
          dependents.size === 0
            ? 'No other registered service depends on the changed services.'
            : `Dependent services affected: ${[...dependents].sort().join(', ')}.`,
      };
    }
    case 'rollback_readiness': {
      const plans = release.evidence.filter((e) => e.kind === 'ROLLBACK_PLAN');
      const tested = plans.filter((e) => e.outcome === 'PASSED');
      if (tested.length > 0) {
        return { value: 0, explanation: 'Rollback plan tested.', evidenceRefs: tested.map((e) => e.id) };
      }
      const documented = plans.filter((e) => e.outcome === 'INFO');
      if (documented.length > 0) {
        return {
          value: 0.5,
          explanation: 'Rollback plan documented but not tested.',
          evidenceRefs: documented.map((e) => e.id),
        };
      }
      return {
        value: 1,
        explanation: plans.length > 0 ? 'Rollback rehearsal failed.' : 'No rollback plan provided.',
        evidenceRefs: plans.map((e) => e.id),
      };
    }
    case 'business_timing': {
      if (!release.plannedStart) {
        return {
          unknown: 'Unknown: no planned deployment time.',
          resolution: 'Set a planned deployment time.',
        };
      }
      const t = Date.parse(release.plannedStart);
      const hit = config.riskConfig.freezeWindows.find(
        (w) => Date.parse(w.start) <= t && t < Date.parse(w.end),
      );
      return hit
        ? { value: 1, explanation: `Planned during the "${hit.name}" window.` }
        : { value: 0, explanation: 'Planned outside configured freeze windows.' };
    }
  }
}

export function assessRisk(input: RiskInput): RiskAssessment {
  const { riskConfig } = input.config;
  const factorKeys = Object.keys(riskConfig.weights) as RiskFactorKey[];
  const missingEvidence: RiskAssessment['missingEvidence'] = [];

  const factors: RiskFactor[] = factorKeys.map((key) => {
    const weight = riskConfig.weights[key];
    const m = measure(key, input);
    if ('unknown' in m) {
      missingEvidence.push({ factor: key, ref: key, resolution: m.resolution });
      return {
        key,
        weight,
        status: 'UNKNOWN',
        value: null,
        contribution: round1(weight * riskConfig.unknownPenalty),
        explanation: m.unknown,
        evidenceRefs: [],
      };
    }
    return {
      key,
      weight,
      status: 'KNOWN',
      value: m.value,
      contribution: round1(weight * m.value),
      explanation: m.explanation,
      evidenceRefs: m.evidenceRefs ?? [],
    };
  });

  const score = round1(
    Math.min(
      100,
      Math.max(
        0,
        factors.reduce((s, f) => s + f.contribution, 0),
      ),
    ),
  );
  const band = bandFor(score, riskConfig.bands);

  const incidents = matchingIncidents(input);
  const gateResults = evaluateGates(riskConfig.gates, {
    hasDbMigration: input.release.changeProfile.hasDbMigration,
    serviceIds: input.release.serviceIds,
    tags: input.release.tags,
    recurrenceCount: input.history.status === 'AVAILABLE' ? incidents.length : null,
    evidence: input.release.evidence,
    preventionComplete: input.history.status === 'AVAILABLE' ? openPrevention(input).length === 0 : null,
  });
  for (const g of gateResults.filter((r) => r.status === 'UNKNOWN')) {
    missingEvidence.push({
      factor: 'gate',
      ref: g.gateId,
      resolution: `Provide ${g.requiresAnyOf.join(' or ')} evidence.`,
    });
  }

  const blockingReasons = gateResults.filter(isBlocking).map((g) => `${g.name}: ${g.reason}`);
  if (band === 'CRITICAL') blockingReasons.push(`Risk score ${score} is in the CRITICAL band.`);

  return {
    score,
    band,
    decision: blockingReasons.length > 0 ? 'BLOCKED' : 'ELIGIBLE',
    blockingReasons,
    factors,
    gateResults,
    historicalWarnings: incidents.map((i) => ({
      incidentId: i.id,
      title: i.title,
      occurredAt: i.occurredAt,
      reason: `Same service and tag (${i.tags.filter((t) => input.release.tags.includes(t)).join(', ')}).`,
    })),
    missingEvidence,
    configVersion: input.configVersion,
    computedAt: input.now.toISOString(),
  };
}
