# Spec — NexaWork Demo Environment

All data is synthetic. NexaWork is a fictional company.

## Seed (`demo.seed` resolver + `scripts/seed-plan.ts`)
- **Services:**
  - Booking API (tier 1, customer-facing; depends on Auth and DB)
  - Authentication Service (tier 1)
  - Notification Service (tier 2)
  - Customer Portal (tier 1; depends on Booking and Auth)
  - Database Infrastructure (tier 1)
- **Teams:** Development, QA, DevOps, Release Management, Operations, Product, CRM, Engineering Management.
- **Role assignments:** the seed maps roles to the **installing admin** and to any accountIds the admin enters in the demo setup form. No real people are hardcoded. A single-person demo works through "demo personas": one admin can act as several roles in demo mode. Separation of duties still requires distinct accounts, so the demo guide asks for 2–3 test accounts on the dev site.
- **History:** one past P1 "Booking API connection pool exhaustion" (published postmortem, tag `db-connection`, with an open prevention action requiring LOAD_TEST).
- **Idempotency:** the seed checks `demo:marker.seedVersion`. A re-run only adds missing items.

## Reset
- Available only when `demoMode` is set and `demo:marker` exists.
- Deletes the app storage written by the seed and by scenarios.
- Jira issues are never deleted. Their keys are listed for manual cleanup.
- Requires the ADMIN role and is audited. The audit record is kept in a separate `audit-reset` record before the purge.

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
