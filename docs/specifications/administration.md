# Spec H — Enterprise Administration, Policy and Authorization

## Business requirements
- BR-H1. An organization configures the app with no code changes and nothing hardcoded.
- BR-H2. A configuration must be validated before it becomes active, and every change is audited.

## Configuration (`OrganizationConfiguration`, versioned)
| Section | Contents |
|---|---|
| organization | name, timezone, demoMode flag |
| services | id, name, tier (1–3), customerFacing, ownerTeamId, ownerAccountIds[], dependsOn[] |
| teams | id, name, defaultAssigneeAccountId?, memberAccountIds[] |
| roleAssignments | accountId → roles[] (ADMIN, INCIDENT_COMMANDER, RELEASE_MANAGER, ENG_MANAGER, QA, DEVOPS, DEVELOPER, OPS, VIEWER) |
| jira | projectKey, taskIssueTypeId, linkTypeName, label |
| severityRules | ordered rules → P1–P4 |
| responsePolicies | see Spec C |
| riskConfig | weights (sum = 100), unknownPenalty, band thresholds, gates[] |
| approvalPolicy | release: required roles by band; mitigation: required roles by severity × type; approval TTL |
| recoveryRequirements | by severity |
| postmortemPolicy | required for severities |
| windows | dedup, correlation, monitoring, freeze windows |
| tags | controlled vocabulary |

## Functional requirements
| ID | Requirement |
|---|---|
| FR-H1 | The admin page edits a **draft** config. `validate` returns structured errors. `activate` stores an immutable version and points `config:active` at it |
| FR-H2 | Validation (Zod + semantic): weights sum to 100, referenced team, service and role IDs exist, no dependency cycles, the Jira project exists and the app can create issues there (dry check via the create-meta API), at least one ADMIN |
| FR-H3 | Policy versioning: policies (risk gates, approval, recovery, response) are versioned. Activation is audited with a diff summary |
| FR-H4 | Separation of duties on activation (configurable): the activator must not be the proposal's author for AI- or system-generated proposals |
| FR-H5 | Integration settings: shows the web-trigger URL and how to set the HMAC secret (`forge variables set --encrypt INGEST_HMAC_SECRET`). The secret is never shown in the UI |
| FR-H6 | Demo controls: seed and reset, enabled only when `demoMode = true` **and** the `demo:marker` exists. Reset deletes only app storage keys created by the seed. It never deletes Jira issues; it lists them for manual cleanup |
| FR-H7 | Failed-events view with replay |

## Authorization model
- `ActorContext = {accountId (from Forge context), roles (from config), teamIds}`.
- A permission matrix in `src/platform/authorization/permissions.ts` maps (action → allowed roles + extra predicates). Examples of predicates: `notCreator`, `isServiceOwner(serviceId)`.
- Bootstrap: on first install no config exists. Admin pages and config edits are then allowed for **Jira administrators**, checked with the Jira permissions API (`ADMINISTER`), until a config with at least one ADMIN is activated. The Jira admin check stays a permanent prerequisite for `config.activate`.
- Default deny: an action that is not in the matrix is denied.

## Acceptance criteria
- **Given** a config whose risk weights sum to 95, **When** it is activated, **Then** VALIDATION_ERROR lists `riskConfig.weights` and the active config is unchanged.
- **Given** a user who is not a Jira admin and holds no ADMIN role, **When** they call `config.activate`, **Then** the result is FORBIDDEN and audited.
- **Given** `demoMode = false`, **When** demo reset is called, **Then** it is FORBIDDEN even for admins.
- **Given** a frontend payload with `roles: ["ADMIN"]`, **Then** it is rejected by `.strict()` and the roles always come from config.

## Test scenarios
- Unit: the permission matrix (every action × role, table-driven, ≥90% branches), validation rules, bootstrap path.
- Security: privilege escalation through the payload, cross-installation access (storage is per install and contains no cross-tenant identifiers), reset outside demo mode.

## Definition of Done
Common DoD.

## Phase 8 implementation decisions
- **Roles tab:** `config.getRoles` / `config.setRoles`.
  - Saving replaces **only** `roleAssignments` and activates a new configuration version through the same path as any activation: validation, optimistic concurrency, audit `config.setRoles`, event `PolicyActivated`.
  - Requires `config.activate`, which means ADMIN and Jira admin.
  - Duplicate accounts are merged, and accounts without roles are removed.
  - **Lockout protection:** the caller can't remove their own ADMIN role.
  - People are found with Jira user search, run as the signed-in user.
- **Status:** Implemented (local), deployed to development.
