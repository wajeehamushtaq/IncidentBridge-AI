# Domain Model

## 1. Bounded contexts

```mermaid
flowchart LR
  CFG[Enterprise Configuration] --> POL[Policy & Governance]
  CFG --> REL[Release Management]
  REL --> RISK[Risk Intelligence]
  LRN[Continuous Learning] --> RISK
  POL --> REL & MIT & REC
  INC[Incident Management] --> ORC[Response Orchestration]
  INC --> MIT[Mitigation Management]
  MIT --> REC[Recovery Management]
  REC --> INC
  INC --> LRN
  REL -. deployments .-> INC
  ALL((all contexts)) --> AUD[Audit & Accountability]
```

| Context | Aggregates it owns | Main collaborators |
|---|---|---|
| Release Management | `Release` (containing `Deployment`[]) | Risk, Policy |
| Risk Intelligence | `RiskAssessment` (immutable snapshot) | Learning (recurrence), Config (weights) |
| Incident Management | `Incident` (containing `Evidence`[], `SuspectedCause`[]) | Release (deployments), Orchestration |
| Response Orchestration | `ResponseTask` | Jira gateway |
| Mitigation Management | `MitigationProposal` (containing `Approval`[]) | Policy, Incident |
| Recovery Management | `RecoveryVerification` | Policy, Incident |
| Policy & Governance | `Policy` → `PolicyVersion` (immutable once active), `PolicyProposal` | Config |
| Audit & Accountability | `AuditEvent` (append-only) | — |
| Continuous Learning | `Postmortem`, `PreventionAction` | Incident, Risk |
| Enterprise Configuration | `OrganizationConfiguration` (versioned) | — |

## 2. Aggregates and invariants

### Release
- Fields: `id`, `name`, `serviceIds[]`, `jiraIssueKeys[]`, `changeProfile`, `evidence[]`, `status`, `assessmentId?`, `approvals[]`, `deployments[]`, `version`, `createdBy`.
- `changeProfile`:
  - `complexity`: LOW | MEDIUM | HIGH | UNKNOWN
  - `hasDbMigration`: boolean | null
  - `dependencyImpact`
  - `rollbackPlan`
  - `plannedWindow`
- Invariants:
  - R1. It cannot reach `AWAITING_APPROVAL` without a current `RiskAssessment` computed from the current evidence hash.
  - R2. It cannot reach `APPROVED` while any mandatory gate is `FAIL` or `UNKNOWN`.
  - R3. The approver may not be `createdBy` (separation of duties). The policy sets how many approvals of which roles are needed.
  - R4. Adding or changing evidence after assessment invalidates the assessment and any approvals, and the release returns to `ASSESSING`.
  - R5. A terminal state (`COMPLETED`, `REJECTED`, `CANCELLED`, `ROLLED_BACK`) is immutable.

### RiskAssessment (value snapshot)
- Fields:
  - `score` (0–100), `band` (LOW/MEDIUM/HIGH/CRITICAL)
  - `factors[]`: `{key, weight, value, contribution, status: KNOWN|UNKNOWN, explanation, evidenceRefs[]}`
  - `gateResults[]`: `{gateId, status: PASS|FAIL|UNKNOWN, reason}`
  - `historicalWarnings[]`
  - `policyVersion`, `configVersion`, `evidenceHash`, `computedAt`
- Rules:
  - An `UNKNOWN` factor contributes the **configured unknown penalty**, never 0.
  - `overallDecision` = BLOCKED if any mandatory gate is FAIL or UNKNOWN. Otherwise it comes from the band and thresholds.

### Incident
- Fields:
  - `id`, `title`, `severity` (P1–P4), `status`, `serviceIds[]`
  - `source` (MANUAL | ALERT), `dedupKey`, `alertCount`
  - `evidence[]`, `suspectedCauses[]`, `causeClassification`
  - `commanderId`, `timeline` (via audit), `version`
- `causeClassification` is one of: `DEPLOYMENT_CORRELATED`, `INFRASTRUCTURE`, `THIRD_PARTY`, `UNKNOWN`, `INSUFFICIENT_EVIDENCE`.
- `SuspectedCause` = `{type, ref, confidence: LOW|MEDIUM|HIGH, status: HYPOTHESIS|CONFIRMED|REJECTED, supportingEvidence[], contradictingEvidence[]}`.
- Invariants:
  - I1. Only one open incident may exist per `dedupKey` within the dedup window. Repeat alerts increment `alertCount` and attach evidence.
  - I2. A cause becomes `CONFIRMED` only through a human command, by the IC or a service owner.
  - I3. `RESTORED` requires a `RecoveryVerification` with status `READY` plus IC confirmation.
  - I4. `CLOSED` requires a postmortem when the severity's policy demands one (P1/P2 by default).
  - I5. `REOPENED` returns the incident to `INVESTIGATING`, keeps its history, and invalidates the recovery verification.

### Evidence (value object)
- Fields:
  - `id`, `kind`: DEPLOYMENT | ALERT | METRIC | LOG_EXCERPT | QA_RESULT | LOAD_TEST | MANUAL_NOTE | MITIGATION_RESULT | OWNER_CONFIRMATION
  - `source`: SIMULATOR | USER | JIRA
  - `summary` (sanitized), `observedAt`, `submittedBy`, `rank?`, `hash`
- Evidence text is **untrusted data**. It is never interpreted as an instruction.

### ResponseTask
- Fields:
  - `id`, `incidentId`, `teamId`, `role`, `title`
  - `jiraIssueKey?`, `idempotencyKey` (= `incidentId:policyRuleId`)
  - `dependsOn[]`, `status` (mirrors Jira: TODO/IN_PROGRESS/DONE + app states PENDING_CREATE/ORPHANED)
  - `acknowledgedAt?`
- Invariants:
  - T1. At most one task per `idempotencyKey`.
  - T2. A task is **blocked** if any `dependsOn` task is not DONE.
  - T3. A task blocks another team when the blocking task belongs to a different team.

### MitigationProposal
- Fields: `id`, `incidentId`, `type` (ROLLBACK/FORWARD_FIX/FEATURE_DISABLE/OPERATIONAL), `description`, `riskNote`, `evidenceRefs[]`, `evidenceHash`, `requiredApproverRoles[]`, `approvals[]`, `status`, `expiresAt`, `executionEvidence?`, `proposedBy`, `version`.
- Invariants:
  - M1. The proposer cannot approve their own proposal.
  - M2. Approvals are valid only while `evidenceHash` is unchanged and `now < expiresAt`. Otherwise status becomes `EXPIRED` or returns to `AWAITING_APPROVAL`.
  - M3. `EXECUTING` requires all required approver roles to be satisfied.
  - M4. Execution evidence must come from a user with the executor role (DevOps or Service Owner).

### RecoveryVerification
- Fields: `incidentId`, `requirements[]` (from config by severity), `checks[]: {requirementId, status: MISSING|PASSED|FAILED, evidenceRef?, verifiedBy?}`, `status` (NOT_READY | READY | FAILED), `confirmedBy?`.
- Invariants:
  - V1. READY ⇔ every mandatory check is PASSED.
  - V2. Only the IC can confirm restoration.
  - V3. A FAILED check reopens the incident.

### Policy / PolicyVersion
- A `PolicyVersion` is immutable after activation. Only one version is active per policy type.
- Activation requires the Admin role, a validation pass and an audit record.
- AI-generated `PolicyProposal`s are inert until an Admin approves and activates them.

### AuditEvent
- Fields: `id`, `at`, `actor` (`accountId` | `system` | `simulator`), `action`, `targetType`, `targetId`, `outcome` (SUCCESS | DENIED | FAILED), `reasons[]`, `correlationId`, `policyVersion?`, `evidenceRefs[]`.
- Append-only. No update or delete API exists in the application layer.

### Postmortem / PreventionAction
- `Postmortem`: `incidentId`, `summary`, `timeline`, `confirmedRootCause`, `contributingFactors[]`, `tags[]`, `serviceIds[]`, `preventionActionIds[]`, `status` (DRAFT/PUBLISHED).
- `PreventionAction`: `id`, `postmortemId`, `title`, `serviceId`, `releaseRequirement?`, `jiraIssueKey`, `status`.
- When the open PreventionActions or the recurrence tags match a new release's services or `changeProfile`, the `historical_recurrence` risk factor rises and the matching gates are flagged.

## 3. Repository interfaces (ports)

```ts
interface Repository<T extends { id: string; version: number }> {
  get(id: string): Promise<T | undefined>;          // strongly consistent
  save(entity: T, expectedVersion: number, outbox: DomainEvent[], audit: AuditEvent[]): Promise<void>; // atomic, throws ConcurrencyError
}
interface ReleaseRepository extends Repository<Release> { listByStatus(s: ReleaseStatus, page: Page): Promise<Paged<Release>> }
interface IncidentRepository extends Repository<Incident> {
  findOpenByDedupKey(key: string): Promise<Incident | undefined>; // read via KVS index key (strong)
  listOpen(page: Page): Promise<Paged<Incident>>;
}
interface JiraGateway {
  createIssue(input: CreateIssueInput, idempotencyKey: string): Promise<{ key: string }>;
  getIssues(keys: string[]): Promise<JiraIssueSnapshot[]>;
  linkIssues(a: string, b: string, type: string): Promise<void>;
  addComment(key: string, adf: unknown): Promise<void>;
}
interface Clock { now(): Date }  interface IdGenerator { next(): string }
```

## 4. Ubiquitous language

| Term | Meaning |
|---|---|
| Gate | A mandatory policy check (`PASS`/`FAIL`/`UNKNOWN`). It overrides the score |
| Factor | A weighted risk input with status `KNOWN`/`UNKNOWN` |
| Correlated | Close in time or scope to a deployment. It is not a confirmed cause |
| Restored | The service works and verification is complete. The incident may still be open |
| Closed | Restored, plus any required postmortem published |
| Prevention complete | All of the postmortem's prevention actions are done |
