/**
 * Deterministic incident correlation and classification (docs/workflows/incident.md).
 * Produces HYPOTHESES only. Correlation is not causation (CLAUDE.md rule 11), and human decisions
 * (CONFIRMED / REJECTED) are carried over unchanged when correlation re-runs.
 */
import type { AlertSignal, ServiceConfig } from '../../../platform/configuration/schema';
import { dependenciesOf } from './severity';
import type {
  Classification,
  DeploymentRecord,
  HypothesisType,
  IncidentEvidence,
  SuspectedCause,
} from './types';

export const HIGH_CONFIDENCE_MINUTES = 30;
const CONFIDENCE_SCORE = { HIGH: 3, MEDIUM: 2, LOW: 1 } as const;

export interface CorrelationInput {
  serviceIds: string[];
  detectedAt: string;
  signals: AlertSignal[];
  deployments: DeploymentRecord[];
  evidence: IncidentEvidence[];
  services: readonly ServiceConfig[];
  correlationWindowMinutes: number;
  previousCauses: SuspectedCause[];
}

export interface CorrelationResult {
  suspectedCauses: SuspectedCause[];
  classification: Classification;
  reasons: string[];
}

const CLASS_FOR: Record<HypothesisType, Classification> = {
  DEPLOYMENT: 'DEPLOYMENT_CORRELATED',
  INFRASTRUCTURE: 'INFRASTRUCTURE',
  THIRD_PARTY: 'THIRD_PARTY',
};

const confidenceFor = (score: number): SuspectedCause['confidence'] =>
  score >= 3 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';

export function correlate(input: CorrelationInput): CorrelationResult {
  const t0 = Date.parse(input.detectedAt);
  const deps = dependenciesOf(input.services, input.serviceIds);
  const causes: SuspectedCause[] = [];

  // 1. Deployment candidates
  for (const d of input.deployments) {
    if (d.phase !== 'COMPLETED' || !d.completedAt) continue;
    const minutesBefore = (t0 - Date.parse(d.completedAt)) / 60_000;
    if (minutesBefore < 0 || minutesBefore > input.correlationWindowMinutes) continue;
    const sameService = input.serviceIds.includes(d.serviceId);
    const dependency = deps.has(d.serviceId);
    if (!sameService && !dependency) continue;
    const confidence: SuspectedCause['confidence'] =
      sameService && minutesBefore <= HIGH_CONFIDENCE_MINUTES
        ? 'HIGH'
        : sameService || minutesBefore <= HIGH_CONFIDENCE_MINUTES
          ? 'MEDIUM'
          : 'LOW';
    causes.push({
      id: `deployment:${d.deploymentId}`,
      type: 'DEPLOYMENT',
      ref: d.deploymentId,
      title:
        `Deployment ${d.version} of ${d.serviceId} completed ${Math.round(minutesBefore)} min before detection` +
        `${sameService ? '' : ' (dependency)'}${d.unapproved ? ' (release was not approved)' : ''}`,
      confidence,
      status: 'HYPOTHESIS',
      score: CONFIDENCE_SCORE[confidence],
      supportingEvidence: [],
      contradictingEvidence: [],
    });
  }

  // 2. Infrastructure and third-party hypotheses from evidence and signals
  const infraEvidence = input.evidence.filter((e) => e.kind === 'INFRA_EVENT');
  const vendorEvidence = input.evidence.filter((e) => e.kind === 'VENDOR_STATUS');
  const stance = (type: HypothesisType, dir: 'SUPPORTS' | 'CONTRADICTS') =>
    input.evidence.filter((e) => e.stance?.hypothesis === type && e.stance.direction === dir);

  const infraScore = infraEvidence.length * 2 + (input.signals.includes('infra') ? 1 : 0);
  if (infraScore > 0 || stance('INFRASTRUCTURE', 'SUPPORTS').length > 0) {
    causes.push({
      id: 'infrastructure',
      type: 'INFRASTRUCTURE',
      ref: null,
      title: 'Infrastructure problem',
      confidence: 'LOW',
      status: 'HYPOTHESIS',
      score: infraScore,
      supportingEvidence: infraEvidence.map((e) => e.id),
      contradictingEvidence: [],
    });
  }
  if (vendorEvidence.length > 0 || stance('THIRD_PARTY', 'SUPPORTS').length > 0) {
    causes.push({
      id: 'third-party',
      type: 'THIRD_PARTY',
      ref: null,
      title: 'Third-party / vendor outage',
      confidence: 'LOW',
      status: 'HYPOTHESIS',
      score: vendorEvidence.length * 2,
      supportingEvidence: vendorEvidence.map((e) => e.id),
      contradictingEvidence: [],
    });
  }

  // 3. Explicit stances adjust every cause of that type
  for (const c of causes) {
    const sup = stance(c.type, 'SUPPORTS');
    const con = stance(c.type, 'CONTRADICTS');
    c.score += sup.length - con.length;
    c.supportingEvidence = [...c.supportingEvidence, ...sup.map((e) => e.id)];
    c.contradictingEvidence = con.map((e) => e.id);
    if (c.type !== 'DEPLOYMENT') c.confidence = confidenceFor(c.score);
  }

  // 4. Carry over human decisions
  const previous = new Map(input.previousCauses.map((p) => [p.id, p]));
  for (const c of causes) {
    const p = previous.get(c.id);
    if (p && p.status !== 'HYPOTHESIS') {
      c.status = p.status;
      if (p.decidedBy) c.decidedBy = p.decidedBy;
      if (p.decisionNote) c.decisionNote = p.decisionNote;
    }
  }
  causes.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  // 5. Classification
  const reasons: string[] = [];
  const confirmed = causes.find((c) => c.status === 'CONFIRMED');
  if (confirmed) {
    reasons.push(`Cause confirmed by a human: ${confirmed.title}.`);
    return { suspectedCauses: causes, classification: CLASS_FOR[confirmed.type], reasons };
  }
  const bestByType = new Map<HypothesisType, number>();
  for (const c of causes.filter((x) => x.status === 'HYPOTHESIS')) {
    bestByType.set(c.type, Math.max(bestByType.get(c.type) ?? -Infinity, c.score));
  }
  const ranked = [...bestByType.entries()].sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;

  if (!top || top[1] <= 0) {
    const hasEvidence = input.evidence.some((e) => e.kind !== 'ALERT');
    reasons.push(
      causes.length > 0
        ? 'Every hypothesis is contradicted or rejected; further investigation is needed.'
        : hasEvidence
          ? 'Evidence exists but points to no known cause pattern.'
          : 'No deployment, infrastructure or vendor evidence yet; further investigation is needed.',
    );
    return {
      suspectedCauses: causes,
      classification: causes.length === 0 && hasEvidence ? 'UNKNOWN' : 'INSUFFICIENT_EVIDENCE',
      reasons,
    };
  }
  if (second && second[1] >= top[1]) {
    reasons.push(
      `Competing hypotheses with equal weight (${top[0]} vs ${second[0]}); evidence is contradictory or insufficient.`,
    );
    return { suspectedCauses: causes, classification: 'INSUFFICIENT_EVIDENCE', reasons };
  }
  reasons.push(
    top[0] === 'DEPLOYMENT'
      ? 'A deployment is the strongest hypothesis. This is correlation, not confirmed causation: a human must confirm it.'
      : `${top[0] === 'INFRASTRUCTURE' ? 'Infrastructure' : 'Third-party'} evidence is the strongest hypothesis; no deployment is blamed without evidence.`,
  );
  return { suspectedCauses: causes, classification: CLASS_FOR[top[0]], reasons };
}
