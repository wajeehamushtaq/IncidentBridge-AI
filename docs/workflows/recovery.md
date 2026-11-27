# Recovery Verification Workflow

```mermaid
stateDiagram-v2
  [*] --> NOT_READY
  NOT_READY --> READY: all mandatory checks PASSED
  READY --> NOT_READY: check invalidated (new failing evidence / mitigation changed)
  NOT_READY --> FAILED: any check FAILED
  READY --> CONFIRMED: IC confirmRestoration
  FAILED --> NOT_READY: incident reopened → new verification round
```

## Requirement types (configurable by severity)

| Requirement | Evidence accepted | Who may submit |
|---|---|---|
| MONITORING_HEALTHY | A healthy signal from the simulator after the mitigation time | simulator (HMAC) or Ops |
| QA_REGRESSION_PASSED | QA_RESULT evidence | QA role |
| SERVICE_OWNER_CONFIRMED | OWNER_CONFIRMATION | The owner of each affected service |
| MITIGATION_EXECUTED | A VERIFIED mitigation | system (derived) |

Default requirements:
- P1: all four.
- P2: everything except QA, which is optional.
- P3/P4: MONITORING_HEALTHY only.

## Three distinct outcomes

1. **Service restored** happens when the recovery is CONFIRMED and the incident reaches RESTORED.
2. **Incident closed** happens when the incident is restored and any required postmortem has been published.
3. **Prevention complete** happens when all prevention actions are DONE. This is tracked separately and does not block closure.

## Given/When/Then

- **Given** a P1 with a VERIFIED mitigation, healthy monitoring and the owner's confirmation but no QA result, **When** readiness is evaluated, **Then** it is NOT_READY with missing = [QA_REGRESSION_PASSED].
- **Given** a READY verification, **When** the IC confirms, **Then** the incident is RESTORED and ServiceRestored is emitted.
- **Given** a failed QA regression, **When** it is submitted, **Then** the verification is FAILED and the incident is reopened to INVESTIGATING.
- **Given** any request from the frontend carrying `force: true` or similar, **Then** the server rejects the request with VALIDATION_ERROR (Zod `.strict()` refuses unknown fields), audits it as DENIED, and leaves the state unchanged.
