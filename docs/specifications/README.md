# Specifications

Each module spec contains:
- business requirements (BR),
- functional requirements (FR),
- non-functional requirements (NFR),
- domain rules,
- acceptance criteria (Given/When/Then),
- security,
- contracts,
- test scenarios,
- a Definition of Done.

The shared invariants live in `../architecture/domain-model.md` and the state machines in `../workflows/`. The specs refer to both rather than repeating them.

| Spec | Module | MVP |
|---|---|---|
| [release-guard.md](release-guard.md) | A ReleaseGuard + Risk Intelligence | Yes |
| [incident-intelligence.md](incident-intelligence.md) | B Incident Intelligence | Yes |
| [team-orchestrator.md](team-orchestrator.md) | C Team Orchestrator | Yes |
| [mitigation.md](mitigation.md) | D Mitigation Management | Yes |
| [recovery-guard.md](recovery-guard.md) | E RecoveryGuard | Yes |
| [audit-trail.md](audit-trail.md) | F AuditTrail | Yes |
| [incident-memory.md](incident-memory.md) | G IncidentMemory | Yes (Confluence deferred) |
| [administration.md](administration.md) | H Enterprise Administration + Policy | Yes |
| [rovo-agent.md](rovo-agent.md) | Reliability Commander | Yes (GET-only) |
| [demo-environment.md](demo-environment.md) | NexaWork seed, reset, simulator | Yes |
| [recovery-verification.md](recovery-verification.md) | Recovery Verification Engine (upgrade 2026-12) | Yes |
| [context-graph.md](context-graph.md) | Incident Context Graph + Teamwork Graph (upgrade 2026-12) | Yes (Teamwork Graph not yet verified on site) |
| [reliability-dashboard.md](reliability-dashboard.md) | Reliability Impact Dashboard (upgrade 2026-12) | Yes |

## Common Definition of Done (applies to every spec)

A feature is done when all of the following hold:

- [ ] The spec is up to date and its acceptance criteria are met.
- [ ] Critical rules have unit tests that were written before the code. Policy, workflow and authz reach ≥90% branch coverage.
- [ ] Server-side authorization is verified by tests, including the DENIED paths.
- [ ] Zod contracts exist for every input and output and are covered by contract tests.
- [ ] Failure states are handled in both the backend and the UI (loading, empty, error, forbidden, partial).
- [ ] Every state change writes an audit record and emits a domain event.
- [ ] Docs and `PROJECT_STATUS.md` are updated. Limitations are disclosed.
- [ ] The feature has been demonstrated on the development site, or is explicitly labelled "not yet verified on site".

## Standard error codes (resolver and action results)

`VALIDATION_ERROR`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT` (stale version), `INVALID_TRANSITION`, `POLICY_DENIED` (with reasons), `PRECONDITION_FAILED` (missing evidence), `DEPENDENCY_UNAVAILABLE` (Jira), `INTERNAL`.
