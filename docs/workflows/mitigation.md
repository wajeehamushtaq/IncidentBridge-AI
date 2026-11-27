# Mitigation Workflow

```mermaid
stateDiagram-v2
  [*] --> PROPOSED
  PROPOSED --> AWAITING_APPROVAL: submit
  AWAITING_APPROVAL --> APPROVED: approve [all required roles satisfied, SoD]
  AWAITING_APPROVAL --> REJECTED: reject [reason]
  AWAITING_APPROVAL --> EXPIRED: expiresAt passed
  APPROVED --> AWAITING_APPROVAL: evidenceChanged (approvals invalidated)
  APPROVED --> EXPIRED: expiresAt passed before execution start
  APPROVED --> EXECUTING: startExecution [executor role]
  EXECUTING --> VERIFIED: recordExecution(success, evidence)
  EXECUTING --> FAILED: recordExecution(failure, evidence)
  PROPOSED --> CANCELLED: cancel
  AWAITING_APPROVAL --> CANCELLED: cancel
  APPROVED --> CANCELLED: cancel
```

- **Types:** ROLLBACK, FORWARD_FIX, FEATURE_DISABLE, OPERATIONAL. No proposal type runs real infrastructure. Humans carry out the change, and the app records their evidence.
- **Required approvers** come from the mitigation policy, by severity and type. Default: a P1 ROLLBACK needs Release Manager + IC.
- **Expiry:** the default TTL for approvals is 60 min. The reconcile trigger and every read both check `now ≥ expiresAt`.
- **Invalidation:** when `IncidentEvidenceAdded` changes the proposal's referenced evidence hash, every collected approval is cleared.
- **On APPROVED**, a Jira execution task is created with idempotency key `mitigation:{id}:exec`.

## Given/When/Then

- **Given** a P1 rollback proposal by user A, **When** A approves it, **Then** DENIED (SoD), audited.
- **Given** a QA engineer (not an approver role), **When** they approve, **Then** DENIED (FORBIDDEN), audited.
- **Given** a proposal approved by the RM and still awaiting the IC, **When** new evidence changes its evidence hash, **Then** the RM approval is cleared.
- **Given** an approved proposal past `expiresAt`, **When** execution starts, **Then** it is DENIED and the status becomes EXPIRED.
