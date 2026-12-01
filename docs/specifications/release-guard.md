# Spec A — ReleaseGuard and Risk Intelligence

## Business requirements
- BR-A1. Find high-risk releases before they deploy, and explain why each one is risky.
- BR-A2. A release cannot reach production approval while a mandatory gate is unmet.
- BR-A3. Lessons from earlier incidents raise the risk of similar releases.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-A1 | Register a release candidate: name, services, linked Jira issue keys (validated against Jira), change profile, planned window |
| FR-A2 | Attach evidence: QA_RESULT, LOAD_TEST, rollback plan, manual note. Each item has its source and submitter |
| FR-A3 | Compute a deterministic `RiskAssessment` with a factor breakdown and gate results |
| FR-A4 | Show missing evidence as UNKNOWN, with "what would resolve it" |
| FR-A5 | Show historical incident warnings (from IncidentMemory) with links |
| FR-A6 | Run an approval workflow with policy-defined required roles and separation of duties |
| FR-A7 | Assess rollback readiness: a plan exists, it was tested (evidence), and the DB migration is reversible (declared) |
| FR-A8 | Record deployment events from the simulator and show a deployment timeline |
| FR-A9 | Show the monitoring status during the monitoring window, including incidents linked to it |

## Risk model v1 (deterministic, configurable)

`score = clamp(0,100, Σ weight_i × value_i)`, where each `value_i ∈ [0,1]`. Weights come from config and must sum to 100, which validation enforces.

| Factor key | KNOWN value rule | UNKNOWN when | Default weight |
|---|---|---|---|
| change_complexity | LOW 0.2, MEDIUM 0.5, HIGH 1.0 | complexity = UNKNOWN | 15 |
| qa_coverage | 1 − (passed required QA suites ÷ required suites) | no QA evidence | 20 |
| historical_recurrence | min(1, 0.5 × matching past incidents in 180d + 0.25 × open prevention actions on these services) | never (0 matches is KNOWN 0) | 20 |
| db_migration | migration with no reversible flag 1.0, reversible 0.5, none 0 | `hasDbMigration` = null | 15 |
| dependency_impact | number of dependent services ÷ total services (from the registry) | the service is not in the registry | 10 |
| rollback_readiness | no plan 1.0, plan untested 0.5, tested 0 | always KNOWN | 15 |
| business_timing | inside a configured freeze or peak window 1.0, else 0 | no planned window | 5 |

- **An UNKNOWN factor** contributes `weight × unknownPenalty`. The default `unknownPenalty` is 0.7, and it is configurable within [0.5, 1]. It never counts as 0.
- **Bands:** LOW <30, MEDIUM 30–59, HIGH 60–79, CRITICAL ≥80. Thresholds are configurable.
- **Gates** are policy rules. Each one has a condition and requires a particular evidence kind.
  - Default gates:
    - (G1) `hasDbMigration` → LOAD_TEST passed;
    - (G2) any service with recurrence ≥1 → linked prevention action done OR an explicit risk acceptance by the Eng Manager;
    - (G3) rollback plan present.
  - A gate evaluates to PASS, FAIL or UNKNOWN. **FAIL or UNKNOWN on a mandatory gate means BLOCKED, whatever the score.**
  - A score in the CRITICAL band also blocks, unless the policy grants an override role (none by default).
- **Explanation:** every factor and gate carries a plain-language `explanation` and `evidenceRefs`.

## Implementation decisions (Phase 2)

These details were settled during implementation. Tests cover each one.

- **Recurrence matching:** a past incident counts as a match when it shares at least one service **and** at least one tag with the release, within the last 180 days. A release with no tags matches nothing, but its open prevention actions still raise the factor. When history is unavailable, the factor is UNKNOWN.
- **Dependency impact:** the number of *transitive* dependents of the changed services, divided by the number of other registered services.
- **QA coverage:** the latest result per required suite wins. When no suites are declared, any passing QA result covers it.
- **Business timing:** uses `riskConfig.freezeWindows[]` (new configuration field, validated: end must be after start).
- **Approval:** each approval satisfies exactly **one** remaining required role. N required roles therefore need N different people, and the creator is never one of them.
- **Who may submit each evidence kind** (`EVIDENCE_SUBMITTER_ROLES`):

  | Kind | Allowed roles | Extra rule |
  |---|---|---|
  | QA_RESULT, LOAD_TEST | QA, DEVOPS, DEVELOPER | |
  | ROLLBACK_PLAN | DEVELOPER, DEVOPS, RELEASE_MANAGER | |
  | RISK_ACCEPTANCE | ENG_MANAGER | Never the release creator |
  | PREVENTION_DONE | ENG_MANAGER, RELEASE_MANAGER | Never the release creator |
  | MANUAL_NOTE | anyone allowed to add evidence | |
- **Evidence text:** control characters are stripped, common secret patterns are redacted (`[REDACTED]`), and the text is capped at 2,000 characters.
- **ASSESSING is transient:** assessment runs synchronously within the same command, so a stored release is never left in ASSESSING.
- **History source:** `history:service:{serviceId}` in KVS (`KvReliabilityHistory`).
  - Phase 2: written only by the admin demo seed (`demo.seedHistory`, which requires demoMode).
  - Phase 5: IncidentMemory will write it when postmortems are published.

## Acceptance criteria
See `../workflows/release.md` for the transition criteria. In addition:
- **Given** all factors are KNOWN and LOW, with a total score of 12, **When** a mandatory gate is UNKNOWN, **Then** the decision is BLOCKED and the gate is listed first.
- **Given** an UNKNOWN `qa_coverage` with weight 20 and a penalty of 0.7, **Then** that factor contributes 14 and is labelled "Unknown — no QA evidence".
- **Given** the same inputs and config version, **When** the assessment runs twice, **Then** the output is identical (determinism).
- **Given** a past P1 "connection pool exhaustion" incident on Booking API tagged `db-connection`, **When** a release changes Booking API with the `db-connection` tag, **Then** `historical_recurrence` > 0 and a warning links that incident.
- **Given** risk weights that do not sum to 100, **When** an admin activates the config, **Then** validation fails and the config is not activated.

## Security
- Approve and reject check the role from config via `context.accountId`, and separation of duties is enforced.
- Linked Jira keys are validated by fetching them **as the user** (`asUser`), which proves the user can see those issues. This prevents linking issues the user cannot access.
- Evidence text is sanitized (no HTML, at most 2KB) and rendered as text.

## Contracts (resolvers)
- `release.create`
- `release.get`
- `release.list`
- `release.addEvidence`
- `release.submitForAssessment`
- `release.approve`
- `release.reject`
- `release.cancel`
- `risk.getAssessment`

Full I/O is defined in `../../contracts/api/resolvers.md`.

## Test scenarios
- Unit: each factor (KNOWN and UNKNOWN), weight validation, band edges (29/30, 59/60, 79/80), gate override, determinism, each transition plus each invalid transition, SoD, stale version.
- Integration: create, assess, block, add evidence, approve, using in-memory adapters, with audit and outbox assertions.
- E2E: Scenario 1.

## Definition of Done
Common DoD (see the specs README), plus Scenario 1 demonstrated with the score breakdown visible in the UI.
