# Release Workflow

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> ASSESSING: submitForAssessment
  ASSESSING --> AWAITING_APPROVAL: assessmentComplete [no mandatory gate FAIL/UNKNOWN]
  ASSESSING --> BLOCKED: assessmentComplete [gate FAIL/UNKNOWN or band over block threshold]
  BLOCKED --> ASSESSING: evidenceUpdated
  AWAITING_APPROVAL --> APPROVED: approve [required approvals met, SoD]
  AWAITING_APPROVAL --> REJECTED: reject
  AWAITING_APPROVAL --> ASSESSING: evidenceUpdated (invalidates approvals)
  APPROVED --> DEPLOYING: DeploymentStarted
  APPROVED --> ASSESSING: evidenceUpdated (invalidates approvals)
  DEPLOYING --> MONITORING: DeploymentCompleted
  DEPLOYING --> FAILED: DeploymentFailed
  MONITORING --> COMPLETED: completeMonitoring [window elapsed, no linked P1/P2]
  MONITORING --> ROLLED_BACK: rollbackRecorded
  FAILED --> ROLLED_BACK: rollbackRecorded
  DRAFT --> CANCELLED: cancel
  ASSESSING --> CANCELLED: cancel
  BLOCKED --> CANCELLED: cancel
  AWAITING_APPROVAL --> CANCELLED: cancel
  APPROVED --> CANCELLED: cancel
  COMPLETED --> [*]
  REJECTED --> [*]
  CANCELLED --> [*]
  ROLLED_BACK --> [*]
```

## Transition guards

| Transition | Actor role | Guards |
|---|---|---|
| submitForAssessment | Release Manager, Developer | ≥1 service. `changeProfile` present (it may hold UNKNOWNs) |
| assessmentComplete | system | The assessment's `evidenceHash` equals the current one |
| approve | Release Manager (policy may add QA, Eng Manager) | Not the creator. Not already approved by this actor. Status AWAITING_APPROVAL. Assessment current. `expectedVersion` matches |
| reject | Release Manager | A reason (≥10 chars) is required |
| DeploymentStarted | simulator (HMAC) | Release APPROVED. Unknown releaseId → deployment recorded as "untracked" for correlation, no state change |
| completeMonitoring | Release Manager or system | The monitoring window has elapsed. No open P1/P2 correlated with this deployment |
| cancel | creator, Release Manager | Not terminal |

Every rejected attempt writes an `AuditEvent{outcome: DENIED, reasons}`.

## Given/When/Then

- **Given** a release with a DB migration, no load-test evidence, and the policy gate "load-test required when DB migration", **When** it is assessed, **Then** the status is BLOCKED and the gate shows UNKNOWN with the reason "load-test evidence missing".
- **Given** a BLOCKED release, **When** passing load-test evidence is added, **Then** it is re-assessed and moves to AWAITING_APPROVAL if no other gate fails.
- **Given** a release created by user A, **When** A approves it, **Then** the result is DENIED (SoD) and the denial is audited.
- **Given** an APPROVED release, **When** new evidence is added, **Then** approvals are invalidated and the status returns to ASSESSING.
- **Given** a stale `expectedVersion`, **When** approve is called, **Then** it fails with CONFLICT and no state change.
