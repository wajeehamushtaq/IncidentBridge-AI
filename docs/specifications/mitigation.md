# Spec D — Mitigation Management

## Business requirements
- BR-D1. Every mitigation is proposed with evidence, approved by the right people, and carried out by a human, and the execution is evidenced.
- BR-D2. An approval should not outlive the evidence it was based on.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-D1 | Propose a mitigation: type, description, evidence references, risk note (blast radius, reversibility) |
| FR-D2 | Derive the required approver roles from the mitigation policy (severity × type) |
| FR-D3 | Approve or reject, with a reason on rejection. Separation of duties applies |
| FR-D4 | Expire approvals after the TTL. Invalidate them when the referenced evidence changes |
| FR-D5 | Once fully approved, create a Jira execution task for the executor team |
| FR-D6 | Record execution evidence from a human (resolver) or a signed `MitigationResult` (simulator), outcome SUCCESS or FAILURE |
| FR-D7 | Assess the mitigation's risk deterministically: ROLLBACK with an irreversible DB migration in the release → HIGH, with a warning |

The state machine and the acceptance criteria are in `../workflows/mitigation.md`.

## Security
- An approver's role comes from config, never from the payload.
- Approvals record `accountId`, time, the evidence hash at approval and the policy version.
- The app never calls infrastructure APIs. `MitigationResult` from the simulator only records evidence.

## Test scenarios
- Unit: every transition, SoD, role mismatch, expiry boundary (`now == expiresAt`), invalidation, multi-role completion.
- Security: forged approver ID in the payload is ignored, approval with a stale version is rejected.
- E2E: the Scenario 2 rollback approval and the Scenario 5 unauthorized approval.

## Definition of Done
Common DoD.
