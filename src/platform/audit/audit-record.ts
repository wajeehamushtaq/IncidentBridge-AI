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
  /** Hash chain fields, set by ChainedAuditStore (absent on records written before chaining). */
  seq?: number;
  prevHash?: string | null;
  hash?: string;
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

/** Flattened, indexed form of an audit record. The full record is kept in `payload` (docs/architecture/data-model.md). */
export const toAuditEntity = (a: AuditRecord) => ({
  at: a.at, // ISO-8601 string: sorts chronologically; ms numbers overflow Forge's 32-bit integer
  correlationId: a.correlationId,
  targetId: a.targetId,
  action: a.action,
  outcome: a.outcome,
  payload: a,
});
export const AUDIT_ENTITY = 'auditlog';
