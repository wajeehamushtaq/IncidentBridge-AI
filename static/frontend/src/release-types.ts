/** Frontend copies of the backend view models (src/modules/release/application/release-service.ts). Display only. */
export type Band = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface RiskFactor {
  key: string;
  weight: number;
  status: 'KNOWN' | 'UNKNOWN';
  value: number | null;
  contribution: number;
  explanation: string;
  evidenceRefs: string[];
}
export interface GateResult {
  gateId: string;
  name: string;
  mandatory: boolean;
  status: 'PASS' | 'FAIL' | 'UNKNOWN' | 'NOT_APPLICABLE';
  reason: string;
  requiresAnyOf: string[];
  evidenceRefs: string[];
  explanation: string;
}
export interface RiskAssessment {
  score: number;
  band: Band;
  decision: 'ELIGIBLE' | 'BLOCKED';
  blockingReasons: string[];
  factors: RiskFactor[];
  gateResults: GateResult[];
  historicalWarnings: { incidentId: string; title: string; occurredAt: string; reason: string }[];
  missingEvidence: { factor: string; ref: string; resolution: string }[];
  configVersion: number;
  computedAt: string;
}
export interface ReleaseEvidence {
  id: string;
  kind: string;
  outcome: 'PASSED' | 'FAILED' | 'INFO';
  suiteId?: string;
  summary: string;
  url?: string;
  source: string;
  submittedBy: string;
  submittedAt: string;
}
export interface Release {
  id: string;
  name: string;
  description: string;
  serviceIds: string[];
  jiraIssues: { key: string; summary: string; status: string }[];
  tags: string[];
  changeProfile: {
    complexity: string;
    hasDbMigration: boolean | null;
    dbMigrationReversible: boolean | null;
    requiredQaSuites: string[];
  };
  plannedStart: string | null;
  evidence: ReleaseEvidence[];
  status: string;
  assessment: RiskAssessment | null;
  approvals: { accountId: string; satisfiedRoles: string[]; at: string }[];
  rejection: { by: string; at: string; reason: string } | null;
  cancellation: { by: string; at: string; reason: string } | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export type ReleaseAction = 'addEvidence' | 'submitForAssessment' | 'approve' | 'reject' | 'cancel';
export interface ReleaseView {
  release: Release;
  requiredApprovalRoles: string[];
  remainingApprovalRoles: string[];
  allowedActions: ReleaseAction[];
  serviceNames: Record<string, string>;
  assessmentStale: boolean;
}
export interface ReleaseSummary {
  id: string;
  name: string;
  status: string;
  serviceIds: string[];
  band: Band | null;
  score: number | null;
  decision: string | null;
  updatedAt: string;
  version: number;
}
export interface FormOptions {
  configured: boolean;
  services: { id: string; name: string; tier: number }[];
  tags: string[];
  canCreate: boolean;
}
export interface AuditRecord {
  id: string;
  at: string;
  correlationId: string;
  actor: { type: string; accountId?: string };
  action: string;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILED';
  reasons: string[];
  policyVersion?: number;
}

export const EVIDENCE_KINDS = [
  'QA_RESULT',
  'LOAD_TEST',
  'ROLLBACK_PLAN',
  'RISK_ACCEPTANCE',
  'PREVENTION_DONE',
  'MANUAL_NOTE',
] as const;

export const FACTOR_LABELS: Record<string, string> = {
  change_complexity: 'Change complexity',
  qa_coverage: 'QA coverage',
  historical_recurrence: 'Historical recurrence',
  db_migration: 'Database migration',
  dependency_impact: 'Dependency impact',
  rollback_readiness: 'Rollback readiness',
  business_timing: 'Business timing',
};
