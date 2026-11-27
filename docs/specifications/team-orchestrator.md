# Spec C — Team Orchestrator

## Business requirements
- BR-C1. Every responsible team receives a clear, role-specific task within minutes of an incident being declared or triaged.
- BR-C2. Ownership and blockers across teams are visible.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-C1 | Response policies: rules of the form `{when: {severity[], serviceTier?, classification?}, create: [{teamId, role, titleTemplate, dependsOn[]}]}` |
| FR-C2 | Map service and team ownership from the registry (owner team, on-call accountId optional) |
| FR-C3 | Create **real Jira issues** in the configured project and issue type, assigned to the team's configured assignee. Each issue gets an "IncidentBridge" label and a description holding the incident link and role instructions (ADF) |
| FR-C4 | Link the response issues to each other and to an incident tracking issue (if configured) using a configured link type |
| FR-C5 | Track acknowledgement: the Jira status moves out of the initial category (via reconcile and on-open refresh) |
| FR-C6 | Task dependencies: show a task as blocked when a dependency is not done, and flag cross-team blockers |
| FR-C7 | Notifications through native Jira behaviour (assignment and mentions in comments). The Jira notify API is a stretch goal, pending verification |
| FR-C8 | Escalation tracking (stretch): an unacknowledged task past `ackDeadline` is flagged on the dashboard |

## Domain rules
- T1–T3 in `../architecture/domain-model.md`.
- Task planning is a pure function: `plan(incident, policyVersion, config) → TaskSpec[]` with stable idempotency keys `incidentId:ruleId:teamId`.
- Re-triage, such as a severity change, re-runs planning. It creates only the missing tasks and never deletes Jira issues.
- **No notification loops.** Comments and updates the app makes in Jira are tagged, and the app ignores Jira events whose actor is the app.

## Acceptance criteria
- **Given** a P1 on Booking API and the default policy, **When** the incident is declared, **Then** tasks are created for DevOps (investigate the deploy), Development (analyse), QA (prepare the regression) and CRM (draft the customer comms). QA depends on Development.
- **Given** the IncidentDeclared event is delivered twice, **Then** each task exists once with exactly one Jira issue.
- **Given** Jira returns 503 on create, **Then** the task stays PENDING_CREATE, the event is retried with backoff, and the UI shows "Jira sync pending".
- **Given** a linked Jira issue was deleted, **When** reconcile runs, **Then** the task is marked ORPHANED and an admin warning appears. The issue is not recreated.
- **Given** the QA task depends on an unfinished Development task, **Then** the incident workspace shows "QA blocked by Development (NEX-123)".

## Security
- Issues are created **as the app** (`asApp`) so team tasks do not depend on the triggering user's permissions. The configured project must be one the admin chose, and the issue content contains no restricted evidence beyond the summary.
- Reads of Jira status use `asApp` for reconcile. User-facing Jira data is fetched `asUser`.

## Test scenarios
- Unit: plan generation, idempotency keys, blocker computation, re-triage delta.
- Integration: create, link, reconcile with a mocked JiraGateway (success, 429, 503, 404 deleted).
- Real-site manual check: issues appear, are assigned, and are linked.

## Definition of Done
Common DoD, plus real Jira issues demonstrated on the dev site.
