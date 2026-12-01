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
export type IncidentAction = 'triage' | 'startInvestigation' | 'addEvidence' | 'decideCause' | 'dismiss';
export interface IncidentView {
  incident: Incident;
  rankedEvidence: (IncidentEvidence & { rank: number })[];
  allowedActions: IncidentAction[];
  serviceNames: Record<string, string>;
  commanderCandidates: string[];
  relatedDeployments: DeploymentRecord[];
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
