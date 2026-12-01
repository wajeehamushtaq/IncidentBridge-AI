/**
 * Deterministic release gate evaluation (Policy & Governance context).
 * A mandatory gate that is FAIL or UNKNOWN blocks a release, whatever its numeric risk score (CLAUDE.md rule 10).
 */
import type { GateConfig } from '../configuration/schema';

export type GateEvidenceKind = GateConfig['requiresAnyOf'][number];
export type EvidenceOutcome = 'PASSED' | 'FAILED' | 'INFO';
export type GateStatus = 'PASS' | 'FAIL' | 'UNKNOWN' | 'NOT_APPLICABLE';

export interface GateFacts {
  /** null = the release does not say whether it changes the database. */
  hasDbMigration: boolean | null;
  serviceIds: readonly string[];
  tags: readonly string[];
  /** Matching past incidents; null = history unavailable. */
  recurrenceCount: number | null;
  evidence: readonly { id: string; kind: string; outcome: EvidenceOutcome }[];
  /** true = no open prevention actions on these services; null = unknown. */
  preventionComplete: boolean | null;
}

export interface GateResult {
  gateId: string;
  name: string;
  mandatory: boolean;
  status: GateStatus;
  reason: string;
  requiresAnyOf: GateEvidenceKind[];
  evidenceRefs: string[];
  explanation: string;
}

type Applicability = { applies: true } | { applies: false } | { applies: 'unknown'; reason: string };

function applicability(gate: GateConfig, f: GateFacts): Applicability {
  const w = gate.when;
  const conditions = [w.always, w.hasDbMigration, w.serviceIds, w.tagsAny, w.recurrenceAtLeast].filter(
    (c) => c !== undefined,
  );
  if (conditions.length === 0) return { applies: false };
  if (w.always === false) return { applies: false };

  const unknown: string[] = [];
  if (w.hasDbMigration !== undefined) {
    if (f.hasDbMigration === null)
      unknown.push('the release does not say whether it includes a database migration');
    else if (f.hasDbMigration !== w.hasDbMigration) return { applies: false };
  }
  if (w.serviceIds && !w.serviceIds.some((s) => f.serviceIds.includes(s))) return { applies: false };
  if (w.tagsAny && !w.tagsAny.some((t) => f.tags.includes(t))) return { applies: false };
  if (w.recurrenceAtLeast !== undefined) {
    if (f.recurrenceCount === null) unknown.push('incident history is unavailable');
    else if (f.recurrenceCount < w.recurrenceAtLeast) return { applies: false };
  }
  return unknown.length > 0 ? { applies: 'unknown', reason: unknown.join('; ') } : { applies: true };
}

function evaluateOne(gate: GateConfig, f: GateFacts): GateResult {
  const base = {
    gateId: gate.id,
    name: gate.name,
    mandatory: gate.mandatory,
    requiresAnyOf: [...gate.requiresAnyOf],
    explanation: gate.explanation,
  };
  const app = applicability(gate, f);
  if (app.applies === false) {
    return {
      ...base,
      status: 'NOT_APPLICABLE',
      reason: 'Conditions do not apply to this release.',
      evidenceRefs: [],
    };
  }
  if (app.applies === 'unknown') {
    return {
      ...base,
      status: 'UNKNOWN',
      reason: `Cannot determine applicability: ${app.reason}.`,
      evidenceRefs: [],
    };
  }

  const relevant = f.evidence.filter((e) => (gate.requiresAnyOf as string[]).includes(e.kind));
  const passing = relevant.filter((e) => e.outcome === 'PASSED');
  if (passing.length > 0) {
    return {
      ...base,
      status: 'PASS',
      reason: `Satisfied by ${passing.map((e) => e.kind).join(', ')} evidence.`,
      evidenceRefs: passing.map((e) => e.id),
    };
  }
  if (gate.requiresAnyOf.includes('PREVENTION_DONE') && f.preventionComplete === true) {
    return {
      ...base,
      status: 'PASS',
      reason: 'All related prevention actions are complete.',
      evidenceRefs: [],
    };
  }
  const failing = relevant.filter((e) => e.outcome === 'FAILED');
  if (failing.length > 0) {
    return {
      ...base,
      status: 'FAIL',
      reason: `Required evidence failed: ${failing.map((e) => e.kind).join(', ')}.`,
      evidenceRefs: failing.map((e) => e.id),
    };
  }
  return {
    ...base,
    status: 'UNKNOWN',
    reason: `No ${gate.requiresAnyOf.join(' or ')} evidence has been provided.`,
    evidenceRefs: [],
  };
}

const rank = (r: GateResult): number => {
  if (r.status === 'NOT_APPLICABLE') return 3;
  if (r.status === 'PASS') return 2;
  return r.mandatory ? 0 : 1;
};

export function evaluateGates(gates: readonly GateConfig[], facts: GateFacts): GateResult[] {
  return gates
    .map((g, i) => ({ r: evaluateOne(g, facts), i }))
    .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map(({ r }) => r);
}

export const isBlocking = (r: GateResult): boolean =>
  r.mandatory && (r.status === 'FAIL' || r.status === 'UNKNOWN');
