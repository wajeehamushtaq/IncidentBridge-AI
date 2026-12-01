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

## Implementation decisions (Phase 4)

- **Proposals** are allowed while the incident is INVESTIGATING or MITIGATING. Evidence references must exist on the incident. A proposal is submitted for approval immediately.
- **The incident-state hash** is computed over the incident's evidence ids and its cause decisions. It is recorded on the proposal and checked lazily on every command and view:
  - a changed hash clears collected approvals and sends an APPROVED proposal back to AWAITING_APPROVAL (`invalidations`++);
  - `now >= expiresAt` makes the proposal EXPIRED (persisted by the reconcile job);
  - starting execution also requires an unchanged hash and an unexpired proposal.
- **Approvers:** each approval satisfies exactly one remaining required role. The proposer can never approve, and the same person cannot approve twice.
- **When a proposal is fully approved**, in the same transaction:
  - the incident moves INVESTIGATING → MITIGATING;
  - a Jira execution task is planned (stable id `incident:mitigation:<id>`).
- **Execution result:**
  - SUCCESS moves the incident MITIGATING → VERIFYING; FAILURE moves it back to INVESTIGATING;
  - the result is attached as MITIGATION_RESULT evidence;
  - it can also arrive as a signed `MitigationResult` ingestion event, accepted only while EXECUTING.
- **Who may cancel:** the proposer or the IC.
- **Risk rating** (FR-D7):
  - FEATURE_DISABLE is LOW; ROLLBACK and OPERATIONAL are MEDIUM; FORWARD_FIX is HIGH for P1 and MEDIUM otherwise.
  - A ROLLBACK of a release with a database migration that is not confirmed reversible becomes HIGH, with a warning.
  - When reversibility is unknown, the rating stays MEDIUM with a caution.
  - The release is found through the strongest deployment hypothesis, then its deployment record, then the release.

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
