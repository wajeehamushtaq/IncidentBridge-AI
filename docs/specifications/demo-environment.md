# Spec — NexaWork Demo Environment

All data is synthetic. NexaWork is a fictional company.

## Seed (`demo.seed` resolver + `scripts/seed-plan.ts`)
- **Services:**
  - Booking API (tier 1, customer-facing; depends on Auth and DB)
  - Authentication Service (tier 1)
  - Notification Service (tier 2)
  - Customer Portal (tier 1; depends on Booking and Auth)
  - Database Infrastructure (tier 1)
  - Payment API (tier 1, customer-facing; depends on Payment Provider and DB). Added in the 2026-12 upgrade
  - Payment Provider (external vendor, `kind: EXTERNAL`; Customer Portal depends on Payment API). Added in the 2026-12 upgrade
- **Teams:** Development, QA, DevOps, Release Management, Operations, Product, CRM, Engineering Management.
- **Role assignments:** the seed maps roles to the **installing admin** and to any accountIds the admin enters in the demo setup form. No real people are hardcoded. A single-person demo works through "demo personas": one admin can act as several roles in demo mode. Separation of duties still requires distinct accounts, so the demo guide asks for 2–3 test accounts on the dev site.
- **History:** one past P1 "Booking API connection pool exhaustion" (published postmortem, tag `db-connection`, with an open prevention action requiring LOAD_TEST).
- **Idempotency:** the seed checks `demo:marker.seedVersion`. A re-run only adds missing items.

## Reset (as implemented in the 2026-12 upgrade; replaces the Phase 0 purge design)
- `demo.reset`: ADMIN, demo mode only. One click in **Admin → Demo scenarios → Reset demo…**, with a confirmation step.
- **It deletes nothing that matters for trust.** Audit records, Jira issues, releases and configuration are kept. A purge would contradict the tamper-evident audit trail, so the Phase 0 purge design was dropped.
- Open incidents created by recorded scenario runs are **archived** through the guarded `archiveSimulated` workflow transition:
  - each archive is audited and emits `IncidentClosed@1`;
  - the incident is closed **without restoration** (`demoArchived`), so the dashboard never counts it as resolved.
- It clears the duplicate-run guards (`demo:run:*`) and sets all simulated telemetry profiles back to RECOVERING.
- Incidents that were not created by a scenario run (manual declarations, signed webhook alerts) are never touched.

## Simulator (`scripts/simulate.ts`, a local Node script)
- It is clearly labelled: every payload carries `source: "SIMULATOR"`, and the UI shows a "Simulated source" badge.
- It signs requests with the HMAC secret taken from a local env var. It sends deployment, alert, QA result, mitigation result and health signal events.
- Commands: `npm run sim -- scenario2:deploy`, `scenario2:alert --repeat 3`, `scenario3:infra-outage`, and so on.

## Scenarios
The scenario descriptions are in PRD §7. Each scenario gets a script in `docs/hackathon/demo-guide.md` (Phase 8).

## Phase 8 implementation decisions
- **In-app demo scenarios:** `demo.runScenario` offers five scenarios: deployment regression, infrastructure failure, insufficient evidence, alert storm and prompt injection.
  - Each run builds **new** SIMULATOR events (`src/platform/demo/scenarios.ts`), validates them with the ingestion schema, and sends them through the **same ingestion router** as the signed web trigger.
  - Judges can therefore test incidents without the signing secret or any command-line tool.
  - Only admins can run scenarios, and only in demo mode. Each run is audited as `demo.runScenario`.
  - Everything downstream (severity, correlation, tasks, approvals) comes from the active configuration.
- `scripts/simulate.mts` stays the signed, external variant and mirrors the same scenarios.
- **Status:** Implemented (local), deployed to development. The scenarios are labelled **Simulated** in the UI.

## Upgrade 2026-12: scenarios A–C, guard, telemetry
| | Key | Events (all `[Simulated]`) | Expected outcome |
|---|---|---|---|
| A | `deployment-regression` | Booking API 2.4.0 deployment with PR-118 and 2 commits (production), then a 5xx alert of 12.5% | P1, DEPLOYMENT_CORRELATED hypothesis. The context graph shows the PR and commits. A rollback needs policy approval. The recovery monitor (`booking-api-recovery`, 5 min window) decides recovery |
| B | `database-migration-failure` | Booking API 2.5.0 with an **irreversible** migration, then a p95 latency alert of 4.2 s, a lock-wait log excerpt and a DB CPU metric | DEPLOYMENT_CORRELATED. The migration appears in the graph as irreversible. The root cause explanation forbids schema-reverting operations without an approved mitigation. The next DB-migration release is held by gate `g1-load-test-for-db-migration` until a LOAD_TEST passes |
| C | `dependency-outage` | Payment API error alert of 18% (HTTP 502), and Payment Provider VENDOR_STATUS evidence | THIRD_PARTY classification, no deployment blamed. The graph shows the external dependency and the downstream Customer Portal. A FEATURE_DISABLE workaround. Recovery under `standard-recovery` (3 min) |
| D–G | infrastructure-failure, insufficient-evidence, alert-storm, prompt-injection | as before | as before |

- **Same pipeline:** events go through `ingestionSchema` and the ingestion router, exactly like signed webhooks. Nothing downstream is scenario-specific.
- **Deterministic:** event shapes are fixed. Ids, run suffixes and timestamps are relative to "now", so repeated runs are independent. The simulated telemetry is a pure function of (service, profile, minute since mitigation).
- **Duplicate prevention:** a run is refused (`PRECONDITION_FAILED`, audited) while the incident of the previous run of the same scenario is open, because new evidence would otherwise attach to the old incident.
- **Telemetry profiles** (per service, admin, demo mode): RECOVERING, REGRESSING or NOT_RECOVERING drive the **Simulated** monitoring provider. The recovery engine applies the same policy evaluation as for signed `MetricSample`s.
- **No real time compression:** a recovery window of 5 minutes takes 5 real minutes. For a faster demo, an admin can lower `healthyWindowMinutes` and `minConsecutiveHealthy` in the configuration (validated).
- **Signed variant:** `scripts/simulate.mts scenario-migration | scenario-vendor | metric-sample --service <id> [--degraded|--regressed]`.
- **Tests:** `tests/e2e/demo-scenarios.test.ts` (A, B, C end to end, guard, reset) and `tests/integration/simulator-contract.test.ts` (signed commands).
