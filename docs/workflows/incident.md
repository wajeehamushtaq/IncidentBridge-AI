# Incident Workflow

```mermaid
stateDiagram-v2
  [*] --> DETECTED
  DETECTED --> TRIAGED: triage [severity set, commander assigned]
  TRIAGED --> INVESTIGATING: startInvestigation
  INVESTIGATING --> MITIGATING: mitigationApproved
  INVESTIGATING --> VERIFYING: noMitigationNeeded [reason]
  MITIGATING --> VERIFYING: MitigationExecuted
  MITIGATING --> INVESTIGATING: mitigationFailed
  VERIFYING --> RESTORED: confirmRestoration [recovery READY, IC]
  VERIFYING --> INVESTIGATING: RecoveryVerificationFailed
  RESTORED --> CLOSED: close [postmortem published if required]
  RESTORED --> INVESTIGATING: reopen
  CLOSED --> INVESTIGATING: reopen [IC, reason]
  DETECTED --> CLOSED: dismissAsFalsePositive [IC, reason]
  VERIFYING --> INVESTIGATING: recovery monitor REGRESSED / RECOVERY_FAILED (policy-driven)
  RESTORED --> INVESTIGATING: regression within the post-restore watch window (automatic reopen)
  note right of CLOSED: archiveSimulated (any non-CLOSED state -> CLOSED) [ADMIN, demo mode, demo-run marker]. Closed WITHOUT restoration
```

**Mapping to the requested recovery lifecycle (upgrade 2026-12):** MITIGATING → **MONITORING** is `VERIFYING`, **RESOLVED** is `RESTORED`, **CLOSED** is `CLOSED`, and MONITORING → **REOPENED** is the automatic return to `INVESTIGATING` with `reopenCount + 1` and a `recoveryHistory` entry. No duplicate states were added (see `docs/specifications/recovery-verification.md`).

Cause classification sits beside the state machine. It does not add states. Its values are `DEPLOYMENT_CORRELATED`, `INFRASTRUCTURE`, `THIRD_PARTY`, `UNKNOWN` and `INSUFFICIENT_EVIDENCE`. An incident can be investigated whatever cause it is attributed to.

## Guards

| Transition | Role | Guards |
|---|---|---|
| declare (manual) | any configured responder | Title, ≥1 service, initial severity |
| declare (alert) | simulator (HMAC) | Dedup: if an open incident has the same dedupKey, merge instead |
| triage | IC, Ops | Severity P1–P4. A commander is assigned |
| confirmRestoration | **IC only** | `RecoveryVerification.status == READY` (checked server-side, re-loaded) |
| close | IC | Postmortem PUBLISHED when the policy requires it for the severity |
| reopen | IC | A reason is required. Recovery is invalidated |
| confirmCause | IC, Service Owner | The cause exists. Contradicting evidence is listed in the audit |
| MONITORING_HEALTHY check (with a recovery policy) | system only | Decided by the recovery monitor. A manual PASS is refused (PRECONDITION_FAILED, audited) |
| archiveSimulated | ADMIN | Demo mode on. The incident carries the `demo:incident:{id}` marker written by a scenario run. Real incidents can never be archived |

## Correlation rules (deterministic)

- A deployment is a **candidate** when it touches an affected service, or a service that the affected service depends on, **and** it completed within `correlationWindow` (default 2h) before the first alert.
- Confidence:
  - HIGH: same service, within 30 min, and the error-rate alert started after the deploy.
  - MEDIUM: same service within the window, or a dependency within 30 min.
  - LOW: otherwise.
- With no candidate, the classification is not "deployment". It becomes INFRASTRUCTURE or THIRD_PARTY if infra or vendor evidence exists, and UNKNOWN otherwise.
- When evidence for one hypothesis is outweighed by contradicting evidence, or the incident holds fewer than the minimum evidence items, the classification is INSUFFICIENT_EVIDENCE.
- Cause status is always HYPOTHESIS until a human confirms it.

## Given/When/Then

- **Given** the same alert (source, alertId) delivered 3 times, **When** ingested, **Then** exactly 1 incident exists with alertCount = 3 and only 1 set of response tasks.
- **Given** Booking API was deployed 12 min before an error-rate alert on Booking API, **When** correlation runs, **Then** the deployment is a HIGH-confidence HYPOTHESIS and the classification is DEPLOYMENT_CORRELATED.
- **Given** no deployment in the last 2h and a DB-infrastructure alert, **When** correlation runs, **Then** the classification is INFRASTRUCTURE and no release is listed as suspect.
- **Given** recovery is NOT_READY because QA is missing, **When** the IC confirms restoration, **Then** the result is DENIED and audited.
- **Given** a non-IC user, **When** they confirm restoration, **Then** the result is DENIED (FORBIDDEN) and audited.
