# Enterprise upgrade (December 2026): assessment and plan

Status of this document: **Phase 1 deliverable**. It is updated at the end of each upgrade phase.

## 1. Assessment of the existing application (2026-12-07)

Baseline before any change: `npm run verify` passed, with 490 backend tests (32 files) and 16 UI tests (3 files).

| Area | What exists | Gaps found |
|---|---|---|
| Incident detection and triage | Signed ingestion (HMAC, nonce, timestamp window), dedup and merge, configurable severity rules, manual declaration, IC triage | No acknowledgement or restoration timestamps on the aggregate, so MTTA and MTTR cannot be computed without scanning the audit |
| Jira coordination | Real Jira tasks created as the app from response policies, dependency links, status sync, cross-team blockers | — |
| Deployment correlation | Deterministic hypotheses with supporting and contradicting evidence; a human confirms or rejects causes | Deployments carry no change metadata (pull requests, commits, migrations) and no environment |
| Approvals and SoD | Permission matrix, `notCreator`, distinct approvers per required role; refusals are audited | — |
| Release risk and gates | 7-factor engine, unknown penalty, mandatory gates override the score | — |
| Recovery (RecoveryGuard) | Per-severity checks; `MONITORING_HEALTHY` passes on **one** healthy signal or one manual click; IC confirms restoration | **No metric thresholds, no healthy window, no timeout, no regression detection.** One healthy signal can prove recovery, which is the weakness the upgrade fixes |
| Rovo agent | `rovo:agent` and 8 GET `action` modules; identity from the invocation context; untrusted-text marking | No root-cause, response-plan, gate-explanation or postmortem-summary tools; no context graph |
| Audit | Hash chain per correlation id; DENIED records for refusals | — |
| Learning | Postmortem draft and publish, prevention Jira tasks, policy proposals, recurrence feeding release risk | — |
| Demo | 5 simulated scenarios through the real ingestion router | No database-migration or third-party-outage scenario; no reset; repeated runs pile up open incidents |
| Reporting | `dashboard.get` permission exists but there is no dashboard | **Planned → built in this upgrade** |

**Duplicated or insecure implementations:** none found. Two items in the security review (SR-1 and the authz sweep) were already fixed. Remaining risks are recorded in `docs/security/threat-model.md`.

**State-machine decision:** the requested lifecycle `MITIGATING → MONITORING → RESOLVED → CLOSED`, with `MONITORING → REOPENED`, already exists under other names:

| Requested | Existing |
|---|---|
| MONITORING | `VERIFYING` |
| RESOLVED | `RESTORED` |
| REOPENED | `verificationFailed` (VERIFYING → INVESTIGATING) and `reopen` (RESTORED/CLOSED → INVESTIGATING) |

No duplicate states are added. The UI shows the recovery decision vocabulary (RECOVERED, MONITORING, REGRESSED, RECOVERY FAILED) on the recovery monitor, which sits inside the incident state.

## 2. Plan (prioritised)

| Phase | Scope | Notes |
|---|---|---|
| 2 Recovery Verification Engine | Configurable recovery policies (thresholds, healthy window, consecutive samples, timeout, regression thresholds, post-restore watch) per service; pure evaluation engine; provider-independent `MonitoringProvider` port with a **Simulated** provider; signed `MetricSample` ingestion; dedup and out-of-order handling; automatic `MONITORING_HEALTHY` decision; regression fails verification, and regression after restoration reopens the incident; recovery monitor UI | Restoration stays IC-confirmed. AI never declares recovery |
| 3 Incident Context Graph | Graph built from authorised sources (configuration registry, deployments with change metadata, real Jira tasks, mitigations, postmortems, similar incidents) with an edge-level `basis` (CONFIGURED, OBSERVED, CORRELATED, CONFIRMED, SIMULATED); downstream impact calculation; interactive SVG graph plus list view | Teamwork Graph only if the official API is usable without allowlisting (see §3) |
| 4 Rovo | New GET actions: context graph, root-cause hypotheses, role-based response plan, release-gate explanation, postmortem summary; prompt update | Read-only; same authorization as the UI |
| 5 Scenarios | Database-migration failure and third-party dependency outage through the same ingestion; run guard against duplicate open runs; one-click reset; telemetry profiles | Simulated data is labelled |
| 6 Impact dashboard | MTTA, MTTR, counts, release failure rate, gate decisions, recovery success rate, reopen count, cross-team activity; filters | Demo data is labelled; no invented improvements |
| 7 Testing | Unit, integration, security and end-to-end flows listed in the request | Only executed results are reported |
| 8 Docs and demo | README, architecture, data model, API, env vars, demo script, Devpost text | 4:30 storyline |

## 3. Platform questions to verify before claiming

- Teamwork Graph read access from Forge: availability, scopes, and whether allowlisting is needed.
- Whether `rovo:skill`, `rovo:agentConnector` and `rovo:mcp` exist in the current manifest reference.

Results are recorded in `docs/architecture/platform-verification.md`.

## 4. Outcome (2026-12-08)

All phases were implemented on the working tree. Nothing is committed or deployed yet.

**Gate results (actual runs):**

| Gate | Backend tests | UI tests | Lint / typecheck / coverage |
|---|---|---|---|
| Baseline (before the upgrade) | 490 | 16 | pass |
| Phase 2 Recovery engine | 540 | 19 | pass |
| Phase 3 Context graph | 557 | 23 | pass |
| Phase 4 Rovo | 576 | 23 | pass. `forge lint`: 0 errors, 1 approval (MAJOR_VERSION_RULE, new scopes) |
| Phase 5 Scenarios | 589 | 25 | pass |
| Phase 6 Dashboard | 601 | 28 | pass |
| Phase 7–8 (final) | **605** (43 files) | **28** (6 files) | pass. Overall coverage: 95.3% statements, 86.2% branches. The ≥90% branch thresholds on workflow, authz, configuration and policy pass |

**Platform answers (§3):**
- The Teamwork Graph is usable from Forge (Preview, no allowlist), as the user, with read scopes. The node fields are unverified (P15–P17).
- `rovo:skill` and `rovo:mcp` exist (Preview) but need `app.rovo` metadata from 2027-01-05. They were not adopted (P18).
- `rovo:agentConnector` is for external agents and is not used.

**Tests changed:** the existing assertions were not weakened.
- Two expectations were updated to the new template data: 7 services, and payment-api as a transitive dependent of the database.
- The closed-loop fixture explicitly opts out of recovery policies, to keep testing the signal and person path.
- The validation fixture gained a recovery policy.

**Still to verify on the dev site** (requires `forge deploy -e development` and an install upgrade approved by an org admin):
1. The Teamwork Graph response shape and its node fields.
2. The new Rovo tools, by running E17–E21 in Rovo chat.
3. The recovery monitor in the real UI.
4. The dashboard on site data.

**Known limitations of the upgrade:**
- Telemetry is simulated in demo mode. No pull-based monitoring provider exists yet (Planned).
- The recovery windows run in real time.
- Teamwork Graph data appears only when a development tool connector has ingested data.
- Confluence runbook search is Planned; runbooks are configured URLs.
- Dashboard bounds: at most 500 incidents and 300 releases per query (reported as `truncated` when exceeded).
- Incidents stored before the upgrade have no `acknowledgedAt` or `restoredAt`, so they are excluded from MTTA and MTTR.
- Demo reset archives incidents. It does not delete them, by design.
