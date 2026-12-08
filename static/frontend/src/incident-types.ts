/** Frontend copies of incident view models (src/modules/incident). Display only. */
export interface SuspectedCause {
  id: string;
  type: 'DEPLOYMENT' | 'INFRASTRUCTURE' | 'THIRD_PARTY';
  ref: string | null;
  title: string;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  status: 'HYPOTHESIS' | 'CONFIRMED' | 'REJECTED';
  score: number;
  supportingEvidence: string[];
  contradictingEvidence: string[];
  decidedBy?: string;
  decisionNote?: string;
}
export interface IncidentEvidence {
  id: string;
  kind: string;
  source: string;
  summary: string;
  serviceId: string | null;
  observedAt: string;
  submittedBy: string;
  stance?: { hypothesis: string; direction: 'SUPPORTS' | 'CONTRADICTS' };
  rank?: number;
}
export interface Incident {
  id: string;
  title: string;
  description: string;
  severity: 'P1' | 'P2' | 'P3' | 'P4';
  status: string;
  serviceIds: string[];
  affectedServiceIds: string[];
  source: 'MANUAL' | 'ALERT';
  alertCount: number;
  alerts: {
    alertId: string;
    signal: string;
    value: number;
    threshold: number;
    summary: string;
    receivedAt: string;
  }[];
  evidence: IncidentEvidence[];
  suspectedCauses: SuspectedCause[];
  classification: string;
  classificationReasons: string[];
  commanderId: string | null;
  businessImpact: { tier: number | null; customerFacing: boolean | null; note: string };
  detectedAt: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  reopenCount?: number;
  recovery: RecoveryVerification | null;
  acknowledgedAt?: string | null;
  restoredAt?: string | null;
  recoveryHistory?: {
    round: number;
    outcome: 'CONFIRMED' | 'FAILED' | 'REGRESSED_AFTER_RESTORE';
    monitorStatus: MonitorStatus | null;
    at: string;
    reasons: string[];
  }[];
  version: number;
}
export interface DeploymentRecord {
  deploymentId: string;
  releaseId: string | null;
  serviceId: string;
  version: string;
  phase: string;
  startedAt: string | null;
  completedAt: string | null;
  unapproved: boolean;
  source: string;
}
export type IncidentAction =
  | 'triage'
  | 'startInvestigation'
  | 'addEvidence'
  | 'decideCause'
  | 'dismiss'
  | 'skipMitigation'
  | 'confirmRestoration'
  | 'close'
  | 'reopen'
  | 'collectTelemetry';
export interface IncidentView {
  incident: Incident;
  rankedEvidence: (IncidentEvidence & { rank: number })[];
  allowedActions: IncidentAction[];
  serviceNames: Record<string, string>;
  commanderCandidates: string[];
  relatedDeployments: DeploymentRecord[];
  submittableChecks: string[];
}
export interface IncidentSummary {
  id: string;
  title: string;
  severity: string;
  status: string;
  classification: string;
  serviceIds: string[];
  alertCount: number;
  detectedAt: string;
  updatedAt: string;
}

export const CLASSIFICATION_LABEL: Record<string, string> = {
  DEPLOYMENT_CORRELATED: 'Deployment-correlated (hypothesis)',
  INFRASTRUCTURE: 'Infrastructure (hypothesis)',
  THIRD_PARTY: 'Third party (hypothesis)',
  UNKNOWN: 'Unknown cause',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
};

export const USER_EVIDENCE_KINDS = [
  'MANUAL_NOTE',
  'METRIC',
  'LOG_EXCERPT',
  'INFRA_EVENT',
  'VENDOR_STATUS',
  'HEALTH_SIGNAL',
  'QA_RESULT',
];

export interface ResponseTask {
  id: string;
  incidentId: string;
  origin:
    { kind: 'POLICY'; policyId: string; taskKey: string } | { kind: 'MITIGATION'; mitigationId: string };
  teamId: string;
  title: string;
  status: 'PENDING_CREATE' | 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'ORPHANED' | 'FAILED';
  jiraIssueKey: string | null;
  assigneeAccountId: string | null;
  lastError: string | null;
  acknowledgedAt: string | null;
  dependsOn: string[];
}
export interface Blocker {
  taskId: string;
  teamId: string;
  blockedBy: { taskId: string; teamId: string; jiraIssueKey: string | null; crossTeam: boolean }[];
}
export interface MitigationProposal {
  id: string;
  incidentId: string;
  type: string;
  description: string;
  riskNote: string;
  risk: { level: 'LOW' | 'MEDIUM' | 'HIGH'; warnings: string[] };
  evidenceRefs: string[];
  requiredRoles: string[];
  approvals: { accountId: string; role: string; at: string }[];
  status: string;
  proposedBy: string;
  proposedAt: string;
  expiresAt: string;
  invalidations: number;
  rejection: { by: string; reason: string } | null;
  cancellation: { by: string; reason: string } | null;
  execution: {
    by: string;
    startedAt: string;
    completedAt?: string;
    outcome?: string;
    summary?: string;
  } | null;
  version: number;
}
export type MitigationAction = 'approve' | 'reject' | 'cancel' | 'startExecution' | 'recordExecution';
export interface MitigationView {
  proposal: MitigationProposal;
  remainingRoles: string[];
  allowedActions: MitigationAction[];
}
export const MITIGATION_TYPES = ['ROLLBACK', 'FORWARD_FIX', 'FEATURE_DISABLE', 'OPERATIONAL'];

export interface RecoveryCheck {
  id: string;
  requirement: string;
  serviceId: string | null;
  status: 'MISSING' | 'PASSED' | 'FAILED' | 'NOT_APPLICABLE';
  evidenceRef: string | null;
  verifiedBy: string | null;
  at: string | null;
  note: string;
}
export interface RecoveryVerification {
  round: number;
  startedAt: string;
  notBefore: string;
  checks: RecoveryCheck[];
  status: 'NOT_READY' | 'READY' | 'FAILED' | 'CONFIRMED';
  confirmedBy: string | null;
  confirmedAt: string | null;
  monitor?: RecoveryMonitor | null;
}

// ---------- Recovery Verification Engine (mirrors src/modules/recovery/domain/monitoring.ts) ----------
export type MonitorStatus = 'MONITORING' | 'RECOVERED' | 'REGRESSED' | 'RECOVERY_FAILED';
export type SampleVerdict = 'HEALTHY' | 'UNHEALTHY' | 'REGRESSION' | 'UNKNOWN';
export interface MetricSample {
  sampleId: string;
  serviceId: string;
  observedAt: string;
  metrics: Record<string, number | undefined>;
  sourceKind: 'SIMULATED' | 'EXTERNAL';
  provider: string;
  receivedAt: string;
}
export interface PolicyCondition {
  metric: string;
  operator: 'LT' | 'LTE' | 'GT' | 'GTE';
  threshold: number;
  regressionThreshold?: number;
}
export interface ServiceMonitor {
  serviceId: string;
  policy: {
    id: string;
    name: string;
    conditions: PolicyCondition[];
    healthyWindowMinutes: number;
    minConsecutiveHealthy: number;
    regressionConsecutive: number;
    recoveryTimeoutMinutes: number;
    postRestoreWatchMinutes: number;
    maxSampleGapMinutes: number;
  };
  samples: MetricSample[];
  status: MonitorStatus;
  decidedAt: string | null;
  streak: { count: number; since: string | null; spanMinutes: number };
  latest: {
    sampleId: string;
    observedAt: string;
    verdict: SampleVerdict;
    conditions: (PolicyCondition & {
      value: number | null;
      outcome: SampleVerdict;
      regressionThreshold: number | null;
    })[];
  } | null;
  reasons: string[];
}
export interface RecoveryMonitor {
  configVersion: number;
  startedAt: string;
  notBefore: string;
  services: ServiceMonitor[];
  unmonitoredServiceIds: string[];
  status: MonitorStatus;
  evaluatedAt: string;
  restoredAt: string | null;
}
export interface PreventionAction {
  id: string;
  title: string;
  serviceId: string;
  releaseRequirement: { evidenceKind: string; tagsAny: string[] } | null;
  taskId: string | null;
  status: 'OPEN' | 'DONE';
}
export interface Postmortem {
  id: string;
  incidentId: string;
  title: string;
  severity: string;
  status: 'DRAFT' | 'PUBLISHED';
  summary: string;
  impact: string;
  timeline: { at: string; action: string; actor: string; outcome: string }[];
  hypotheses: { id: string; title: string; status: string; confidence: string }[];
  confirmedRootCause: string;
  contributingFactors: string[];
  tags: string[];
  mitigationSummary: string[];
  preventionActions: PreventionAction[];
  detectedAt: string;
  restoredAt: string | null;
  authors: string[];
  publishedAt: string | null;
  version: number;
}
export interface PostmortemView {
  postmortem: Postmortem | null;
  canGenerate: boolean;
  canEdit: boolean;
  canPublish: boolean;
  similar: {
    postmortemId: string;
    incidentId: string;
    title: string;
    score: number;
    publishedAt: string | null;
  }[];
  recurring: { serviceId: string; tag: string; count: number; postmortemIds: string[] }[];
  allowedTags: string[];
  services: { id: string; name: string }[];
}
