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

## Security
- `confirmRestoration` is IC-only and checked server-side. No client flag skips the checks.
- Owner confirmation is accepted only from accountIds that the registry lists as owners of that service.

## Test scenarios
- Unit: readiness for each severity, partial owners, evidence predating the mitigation, failure leading to reopen.
- Security: non-IC confirmation, a confirmation forged for another service owner.
- E2E: Scenario 2 recovery with QA blocking, then restore.

## Definition of Done
Common DoD.
