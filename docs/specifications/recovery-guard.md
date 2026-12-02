# Spec E — RecoveryGuard

## Business requirements
- BR-E1. A service is declared restored only when reliable evidence shows it is.
- BR-E2. Restoration, closure and completed prevention are kept apart.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-E1 | Create a `RecoveryVerification` from the configured requirements for the incident's severity when the incident enters VERIFYING. Re-create it after a reopen |
| FR-E2 | Accept evidence for each requirement type from the allowed submitters (table in `../workflows/recovery.md`) |
| FR-E3 | Evaluate readiness as a pure function: `readiness(requirements, checks) → {status, missing[], failed[]}` |
| FR-E4 | Let the IC confirm restoration. The server re-evaluates readiness when it receives the request |
| FR-E5 | When a check fails, mark the verification FAILED and reopen the incident |
| FR-E6 | Show a recovery workspace with required checks, their status, the evidence for each, who verified it, and which actions are allowed for the current user |

## Acceptance criteria
Defined in `../workflows/recovery.md`. In addition:
- **Given** that service owner confirmation is required for Booking API and Notification Service, **When** only the Booking API owner confirms, **Then** the check stays MISSING for Notification Service.
- **Given** monitoring healthy evidence with `observedAt` earlier than the mitigation execution time, **Then** that evidence does not satisfy MONITORING_HEALTHY.

## Implementation decisions (Phase 5)

- **Storage:** the verification is embedded in the incident aggregate (`incident.recovery`, `verificationRounds`), so the incident status and its recovery state always change atomically.
- **When a round starts:**
  - automatically when a mitigation is recorded as SUCCESS (MITIGATING → VERIFYING; MITIGATION_EXECUTED is PASSED and references the mitigation);
  - or through the IC-only "no mitigation needed" command, which requires a reason (MITIGATION_EXECUTED becomes NOT_APPLICABLE and records that reason).
- **Checks:** one per configured requirement, plus one `SERVICE_OWNER_CONFIRMED:<service>` per observed service.
- **Who may submit evidence:**
  - QA regression: QA role only, or a signed `QaResult` (REGRESSION) for the incident;
  - owner confirmation: only accounts listed in the service's `ownerAccountIds` (the error message explains when none are configured);
  - monitoring: Ops, DevOps, developers or the IC, or automatically from a signed `HealthSignal` for an observed service.
- **Monitoring evidence must be observed at or after `notBefore`** (the mitigation completion time). Earlier signals are kept as evidence but never satisfy the check.
- **A FAILED check** fails the round, moves the incident VERIFYING → INVESTIGATING, and emits `RecoveryVerificationFailed`.
- **Restoring:** "confirm restoration" is IC-only and re-checks readiness on the server. The incident becomes RESTORED and `ServiceRestored` is emitted.
- **Closing:** RESTORED → CLOSED. It requires a PUBLISHED postmortem when the severity is in `postmortemRequiredFor`.
- **Reopening:** RESTORED or CLOSED → INVESTIGATING (IC, with a reason). The recovery is cleared, `closedAt` is reset and `reopenCount` is incremented.

## Security
- `confirmRestoration` is IC-only and checked server-side. No client flag skips the checks.
- Owner confirmation is accepted only from accountIds that the registry lists as owners of that service.

## Test scenarios
- Unit: readiness for each severity, partial owners, evidence predating the mitigation, failure leading to reopen.
- Security: non-IC confirmation, a confirmation forged for another service owner.
- E2E: Scenario 2 recovery with QA blocking, then restore.

## Definition of Done
Common DoD.
