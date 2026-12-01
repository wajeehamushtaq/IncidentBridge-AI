/** Release Management domain types (docs/architecture/domain-model.md). */
import type { Role } from '../../../platform/authorization/roles';
import type { ReleaseState } from '../../../platform/workflow/machines';
import type { RiskAssessment } from '../../risk/domain/risk-engine';

export const RELEASE_EVIDENCE_KINDS = [
  'QA_RESULT',
  'LOAD_TEST',
  'ROLLBACK_PLAN',
  'RISK_ACCEPTANCE',
  'PREVENTION_DONE',
  'MANUAL_NOTE',
] as const;
export type ReleaseEvidenceKind = (typeof RELEASE_EVIDENCE_KINDS)[number];

export const COMPLEXITIES = ['LOW', 'MEDIUM', 'HIGH', 'UNKNOWN'] as const;
export type Complexity = (typeof COMPLEXITIES)[number];

export interface ReleaseEvidence {
  id: string;
  kind: ReleaseEvidenceKind;
  /** PASSED or FAILED for results. INFO for documents, e.g. an untested rollback plan or a note. */
  outcome: 'PASSED' | 'FAILED' | 'INFO';
  /** QA suite identifier, used by qa_coverage. */
  suiteId?: string;
  summary: string;
  url?: string;
  source: 'USER' | 'SIMULATOR' | 'JIRA';
  submittedBy: string;
  submittedAt: string;
}

export interface ChangeProfile {
  complexity: Complexity;
  /** null = not declared, which is treated as UNKNOWN and never as "no migration". */
  hasDbMigration: boolean | null;
  dbMigrationReversible: boolean | null;
  /** QA suites that must pass for this release (qa_coverage). */
  requiredQaSuites: string[];
}

export interface LinkedJiraIssue {
  key: string;
  summary: string;
  status: string;
}

export interface Approval {
  accountId: string;
  /** Required roles this approval satisfied. */
  satisfiedRoles: Role[];
  at: string;
  evidenceHash: string;
  policyVersion: number;
}

export interface Release {
  id: string;
  name: string;
  description: string;
  serviceIds: string[];
  jiraIssues: LinkedJiraIssue[];
  tags: string[];
  changeProfile: ChangeProfile;
  plannedStart: string | null;
  evidence: ReleaseEvidence[];
  status: ReleaseState;
  assessment: RiskAssessment | null;
  /** Hash of the inputs the assessment was computed from. A mismatch means the assessment is stale. */
  assessmentHash: string | null;
  approvals: Approval[];
  rejection: { by: string; at: string; reason: string } | null;
  cancellation: { by: string; at: string; reason: string } | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}
