/** Incident Management domain types (docs/architecture/domain-model.md, docs/specifications/incident-intelligence.md). */
import type { AlertSignal, Severity } from '../../../platform/configuration/schema';
import type { IncidentState } from '../../../platform/workflow/machines';
import type { RecoveryVerification } from '../../recovery/domain/recovery';

export const INCIDENT_EVIDENCE_KINDS = [
  'ALERT',
  'DEPLOYMENT',
  'METRIC',
  'LOG_EXCERPT',
  'INFRA_EVENT',
  'VENDOR_STATUS',
  'HEALTH_SIGNAL',
  'QA_RESULT',
  'MITIGATION_RESULT',
  'MANUAL_NOTE',
] as const;
export type IncidentEvidenceKind = (typeof INCIDENT_EVIDENCE_KINDS)[number];

export const HYPOTHESIS_TYPES = ['DEPLOYMENT', 'INFRASTRUCTURE', 'THIRD_PARTY'] as const;
export type HypothesisType = (typeof HYPOTHESIS_TYPES)[number];

import type { Classification } from '../../../platform/configuration/schema';
export type { Classification };

export interface EvidenceStance {
  hypothesis: HypothesisType;
  direction: 'SUPPORTS' | 'CONTRADICTS';
}

export interface IncidentEvidence {
  id: string;
  kind: IncidentEvidenceKind;
  source: 'SIMULATOR' | 'USER' | 'JIRA';
  /** Sanitized, untrusted text. Always rendered as text and never interpreted. */
  summary: string;
  serviceId: string | null;
  observedAt: string;
  submittedBy: string;
  /** Optional explicit stance, e.g. "this log contradicts the deployment hypothesis". */
  stance?: EvidenceStance;
  /** Reference to a domain object, e.g. a deployment id. */
  ref?: string;
}

export interface AlertRecord {
  alertId: string;
  signal: AlertSignal;
  serviceId: string;
  value: number;
  threshold: number;
  summary: string;
  receivedAt: string;
}

export interface SuspectedCause {
  /** Stable id: `deployment:{deploymentId}`, `infrastructure` or `third-party`. */
  id: string;
  type: HypothesisType;
  ref: string | null;
  title: string;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  /** HYPOTHESIS until a human confirms or rejects it (CLAUDE.md rule 11). */
  status: 'HYPOTHESIS' | 'CONFIRMED' | 'REJECTED';
  score: number;
  supportingEvidence: string[];
  contradictingEvidence: string[];
  decidedBy?: string;
  decisionNote?: string;
}

export interface DeploymentRecord {
  deploymentId: string;
  releaseId: string | null;
  serviceId: string;
  version: string;
  phase: 'STARTED' | 'COMPLETED' | 'FAILED' | 'ROLLED_BACK';
  startedAt: string | null;
  completedAt: string | null;
  /** True when the release was not APPROVED at deploy time (governance signal). */
  unapproved: boolean;
  source: 'SIMULATOR';
  /** Absent on deployments recorded before environments were tracked: treated as production. */
  environment?: 'production' | 'staging' | 'development';
  /** Change metadata reported with the deployment (simulated source). Text is sanitized and untrusted. */
  changes?: DeploymentChanges;
}

export interface DeploymentChanges {
  pullRequests: { id: string; title: string; url?: string; author?: string; repository?: string }[];
  commits: { sha: string; message: string }[];
  migrations: { id: string; description: string; reversible: boolean }[];
}

export interface Incident {
  id: string;
  title: string;
  description: string;
  severity: Severity;
  status: IncidentState;
  /** Services where the problem was observed. */
  serviceIds: string[];
  /** Observed services plus registered services that depend on them (impact). */
  affectedServiceIds: string[];
  source: 'MANUAL' | 'ALERT';
  dedupKey: string | null;
  alertCount: number;
  alerts: AlertRecord[];
  evidence: IncidentEvidence[];
  suspectedCauses: SuspectedCause[];
  classification: Classification;
  classificationReasons: string[];
  commanderId: string | null;
  businessImpact: { tier: number | null; customerFacing: boolean | null; note: string };
  detectedAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  reopenCount: number;
  /** Set when a demo reset archived this simulated incident. It was closed without restoration: never counted as resolved. */
  demoArchived?: { at: string; by: string } | null;
  /** Current (or last) recovery verification round. null until the incident first enters VERIFYING. */
  recovery: RecoveryVerification | null;
  verificationRounds: number;
  /** First triage (acknowledgement) time: MTTA. Optional: absent on incidents stored before the dashboard. */
  acknowledgedAt?: string | null;
  /** Last confirmed restoration time: MTTR (detection to verified recovery). */
  restoredAt?: string | null;
  /** Concluded verification rounds (bounded), for explainability and the recovery success rate. */
  recoveryHistory?: RecoveryOutcome[];
  version: number;
}

export interface RecoveryOutcome {
  round: number;
  outcome: 'CONFIRMED' | 'FAILED' | 'REGRESSED_AFTER_RESTORE';
  monitorStatus: 'MONITORING' | 'RECOVERED' | 'REGRESSED' | 'RECOVERY_FAILED' | null;
  at: string;
  reasons: string[];
}
