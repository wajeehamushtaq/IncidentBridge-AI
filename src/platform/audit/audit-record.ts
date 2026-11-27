/** Application-level append-only audit record (docs/specifications/audit-trail.md). */
export type AuditOutcome = 'SUCCESS' | 'DENIED' | 'FAILED';

export interface AuditActor {
  type: 'user' | 'system' | 'simulator';
  accountId?: string;
}

export interface AuditRecord {
  id: string;
  at: string;
  actor: AuditActor;
  action: string;
  targetType: string;
  targetId: string;
  outcome: AuditOutcome;
  reasons: string[];
  correlationId: string;
  policyVersion?: number;
  evidenceRefs: string[];
}

export type AuditInput = Omit<AuditRecord, 'id' | 'at' | 'reasons' | 'evidenceRefs'> & {
  reasons?: string[];
  evidenceRefs?: string[];
};

const MAX_REASON = 500;

export function createAuditRecord(input: AuditInput, id: string, at: Date): AuditRecord {
  return {
    ...input,
    id,
    at: at.toISOString(),
    // Reasons are shown to users. Cap them and keep them as plain text.
    reasons: (input.reasons ?? []).slice(0, 20).map((r) => r.slice(0, MAX_REASON)),
    evidenceRefs: input.evidenceRefs ?? [],
  };
}
