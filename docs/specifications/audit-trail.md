# Spec F — AuditTrail

## Business requirements
- BR-F1. Every significant decision can be traced to who made it, when, under which policy, and on what evidence.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-F1 | Record an `AuditEvent` (fields listed in the domain model) for: incident creation, risk assessment, policy decisions (allow and deny), task assignment, approval and rejection, mitigation execution, recovery verification, every state transition, config changes, policy activation, security denials (bad signature, forbidden) |
| FR-F2 | Write the audit record in the **same transaction** as the state change it describes. Denied attempts are written on their own |
| FR-F3 | Show the timeline per incident or release (by correlationId) and a global admin view (by time), both paginated |
| FR-F4 | Hash-chain each record: `hash = sha256(prevHash + canonicalJSON(record))`, chained per correlationId. The chain can be verified from the admin view to **detect** tampering at the application level. This is not legal immutability |

## Rules
- The application layer exposes no update or delete operation on audit records.
- Audit records hold evidence *references* and sanitized reasons, never secrets or raw payloads.
- Wording in the UI and docs: "application-level append-only audit log". There must be **no** compliance claims.

## Test scenarios
- Unit: an audit record exists for every use case (table-driven), DENIED records carry reasons, the hash chain verifies, tampering is detected.
- Integration: the transaction includes the audit record (simulated failure leaves no partial state).

## Definition of Done
Common DoD.
