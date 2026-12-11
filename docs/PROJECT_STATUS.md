# Project Status

**Last updated:** 2026-12-08. **Current phase:** 8 (Submission) plus the December enterprise upgrade (local, not yet deployed). 605 backend tests and 28 UI/accessibility tests (`npm run verify`, exit 0).
**Deadline:** Codegeist 2026, Dec 22, 2026, 12:00pm PT (verified from the official rules).
**Dev site:** `one-atlas-uydc.atlassian.net` (Forge demo site, active until 2027-02-25).

## Phase tracker
| Phase | Target dates | Status |
|---|---|---|
| 0 Specifications | Nov 26–27 | ☑ Done (commit `docs: Phase 0 …`) |
| 1 Foundation | Nov 28–30 | ☑ Verified on site 2026-12-01: 9/9 storage self-test checks pass, configuration v1 activated, identity and roles resolved, Rovo **enabled** |
| 2 ReleaseGuard | Dec 1–4 | ☑ Verified on site 2026-12-07 with three real users. A DB-migration release was BLOCKED by the mandatory load-test gate despite its MEDIUM score. Once the load-test evidence was added and the approval policy changed in configuration (MEDIUM requires RELEASE_MANAGER + ENG_MANAGER), the creator had no approve option and two distinct approvers took it to APPROVED, with audit entries under their names |
| 3 Incident Intelligence | Dec 5–8 | ☑ Verified on site 2026-12-01: signed ingestion live; Scenarios 2, 3, 4 and 6 run through the real web trigger; bad signature returns 401 and replay returns 401. Two site-only bugs found and fixed (legacy config defaults, empty-string attribute) |
| 4 Orchestration + Mitigation | Dec 9–12 | ☑ Verified on site 2026-12-01: triage of a simulated P1 created 5 real Jira issues (NEX-1..5) as the app, with dependency link and cross-team blocker; audit shows tasks.update per issue. Mitigation approval flow needs multiple test users (pending walkthrough) |
| 5 Recovery, Audit, Learning | Dec 13–15 | ◐ Deployed. On the site: recovery to restoration, postmortem published, prevention Jira task created, proposal activated, next release BLOCKED by recurrence with the real incident linked. Lost-update bug found and fixed (337 tests) |
| 6 Rovo | Dec 16–17 | ☑ Verified on site 2026-12-03: agent "Reliability Commander" answers in Rovo chat from live data, refuses to approve, ignores injected instructions. 5/16 eval cases passed (owner-reported); full run pending |
| 7 Hardening | Dec 18–19 | ◐ Display names (verified on site 2026-12-03), code splitting, UI and accessibility tests, resolver authorization sweep and security review (SR-1 fixed), multi-user release approval walkthrough (2026-12-07). Pending: full eval run with transcripts; optional mitigation approval walkthrough |
| U Enterprise upgrade (`docs/upgrade/2026-12-enterprise-upgrade.md`) | Dec 7–8 | ◐ Implemented locally, all gates green. Includes the Recovery Verification Engine, Incident Context Graph (+ Teamwork Graph), 4 new Rovo tools, scenarios B and C with run guard and reset, the Reliability Impact Dashboard, and the 7 E2E flows. **Pending:** dev deploy plus install upgrade (new read-only graph scopes, org admin consent), site verification, E17–E21 in Rovo chat, commit |
| 8 Submission | Dec 20–21 | ◐ Judge experience: Roles tab and in-app demo scenarios (deployed to development). Judge guide, Devpost text and video script drafted in `docs/submission/`. Production deployed 2026-12-11 (version 2.0.0, owner-approved; verify 605 + 28 tests, forge lint clean; storage indexes ACTIVE). Video recorded by the owner. Pending: installation link (developer console → Distribution), YouTube upload, AI eval results in the Devpost text, submission. `INGEST_HMAC_SECRET` is not set in production, so external signed ingestion returns 503 there; in-app demo scenarios do not need it |

## Feature status
Legend:
- **Implemented**: works on the dev site.
- **Implemented (local)**: covered by tests, but not yet verified on the site.
- **Simulated**: a labelled stand-in.
- **Planned**: not built yet.

| Feature | Status |
|---|---|
| Workflow engine + release/incident/mitigation/recovery state machines | Implemented (local) |
| Permission matrix, SoD/ownership/Jira-admin predicates, bootstrap | Implemented (local) |
| Configuration schema, semantic validation, versioned activation with audit and outbox | Implemented (local) |
| Event envelope/registry, idempotent consumer, retry and failed-event store | Implemented (local) |
| Forge adapters (KVS, CES transactions, Queue, Jira permission check) | Implemented (local). Needs the site self-test |
| Custom UI: home page (identity, Rovo status), admin page (JSON config editor, self-test) | Implemented (local), builds |
| CI (typecheck, lint, format, tests + coverage, frontend build, gitleaks) | Implemented. Runs on push |
| ReleaseGuard: release registration, Jira issue linking (as user), evidence, deterministic risk engine (7 factors, unknown penalty, bands), policy gates, approvals with SoD and distinct approvers, reject/cancel, audit timeline | Implemented (local) |
| Release workspace UI (list + filter, create form, detail with factors/gates/missing evidence/warnings/approvals/evidence/timeline) | Implemented (local), builds |
| NexaWork configuration template + demo incident-history seed (synthetic, demoMode only) | Implemented (local) |
| Manual GitHub Actions deploy to development (`deploy-dev.yml`) | Implemented. Probe run 46587820885: all Atlassian endpoints returned 200 from GitHub |
| Incident Intelligence: manual declaration, signed ingestion (HMAC, timestamp window, nonce replay protection, fail closed), alert dedup and merge, severity rules, affected services, deployment correlation (hypotheses only), classification incl. insufficient evidence, evidence ranking, cause confirm/reject by IC or owner, dismissal, timeline | Implemented (local) |
| Deployment events change release state (APPROVED to DEPLOYING to MONITORING, FAILED, ROLLED_BACK); unapproved deployments flagged | Implemented (local) |
| Incident workspace UI and release deployment timeline | Implemented (local), builds |
| Event simulator (`scripts/simulate.mts`, local or the `simulate.yml` workflow) | **Simulated** source, implemented |
| Team Orchestrator: configurable response policies, idempotent task planning, real Jira issue creation as the app (adopt by label, linked dependencies, assignee), status sync (ack, done, orphaned), cross-team blockers, scheduled reconcile | Implemented (local) |
| Mitigation: proposals with risk rating, distinct approvers, SoD, expiry, invalidation on new evidence, Jira execution task, human-recorded execution (and signed MitigationResult), incident state changes | Implemented (local) |
| Outbox redelivery and scheduled reconcile trigger (every 5 min) | Implemented (local) |
| RecoveryGuard: per-severity checks, owner/QA/monitoring evidence (manual or signed events), IC-only restoration, close requires postmortem, reopen | Implemented (local) |
| AuditTrail hash chain per correlation id, admin explorer and chain verification | Implemented (local) |
| IncidentMemory: postmortem generation and publish, history feeding release risk, prevention Jira tasks, policy proposals with admin activation, similarity and recurrence | Implemented (local) |
| Signed QaResult ingestion (CI pipelines) for incidents and releases | Implemented (local) |
| Rovo agent "Reliability Commander": 8 GET actions with UI-equal authorization, context-only identity, untrusted-text marking, size cap; Ask buttons via `rovo.open` | Implemented (verified in Rovo chat) |
| Admin roles form (Roles tab) and in-app demo scenarios (**Simulated** events through the real ingestion pipeline) | Implemented (local), deployed to development |
| Recovery Verification Engine (policies, monitor, regression reopen, sweep) | Implemented (local). Provider **Simulated** (demo mode); signed `MetricSample` ingestion implemented |
| Incident Context Graph (graph + list, bases, impact, answers, source status) | Implemented (local) |
| Teamwork Graph linked PRs/deployments (as the user) | Implemented, **not verified on site** |
| Rovo tools: explain-root-cause, generate-response-plan, explain-release-gate, summarize-postmortem; upgraded get-incident-context | Implemented (local), contract and E2E tested; chat evaluation pending |
| Demo scenarios B (DB migration) and C (third-party outage), expected outcomes, duplicate-run guard, reset via guarded `archiveSimulated`, telemetry profiles UI | Implemented (local). Events **Simulated** |
| Reliability Impact Dashboard (`dashboard.get`, Reliability impact tab) | Implemented (local) |
| Pull-based monitoring providers, Confluence runbook search | Planned |
| Forms for the rest of the configuration (instead of JSON) | Planned |
| Monitoring/CI/QA sources | Planned as **Simulated** (signed simulator, Phase 3) |
| Outbox redelivery (scheduled reconciler) | Planned (Phase 4, backlog C-3) |
| Confluence publishing | Deferred (stretch) |

## Blockers
1. ~~App registration~~. Done 2026-11-27 (app id `ebb52597-…`). Environments: development, staging, production.
3. ~~Repository secrets for CI deploy~~. Added 2026-12-01. Deploy run 46591581707 linted, deployed and installed on `one-atlas-uydc.atlassian.net`.
2. **Network blocked by Atlassian's firewall (AWS WAF "Human Verification").** Since 2026-11-27, requests from this machine's IP get an HTTP 405 captcha page from developer.atlassian.com, from the Forge runtime CDN (`forge-node-runtime.prod-east.frontend.public.atl-paas.net`) and from the demo site itself. `api.atlassian.com` still works.
   - Effect: `forge lint` crashes (it downloads API specifications from developer.atlassian.com), and `forge deploy` fails while fetching the runtime component.
   - The user's browser on the same network passes (2026-12-01: `/status` returns RUNNING), so the WAF blocks non-browser clients from this IP.
   - **Resolution:** deploy from GitHub Actions, whose runners are not blocked (blocker 3).
   - **2026-12-03: resolved on a different network.** developer.atlassian.com, the runtime CDN and the site return 200, and `forge lint` runs locally. GitHub Actions stays the deploy path because it is reproducible.

## Decisions log
- 2026-11-27: Target "Apps for Software Teams" plus the "Best Agents – Rovo" bonus. Both are confirmed eligible under the official rules.
- 2026-11-27: GitHub remote `origin` = github.com/wajeehamushtaq/IncidentBridge-AI (private). Phase 0 pushed.
- 2026-11-27: Judging penalises "a single hardcoded demo path", so every flow must run from configuration and data entered in the UI.
- The installation link needs a production deploy. That requires the user's explicit approval (Phase 8).
- 2026-11-27: Node 24.22.3 installed through nvm and set as default. Forge CLI 16.0.0 reinstalled under Node 24.
- 2026-11-27: Using a Forge demo site (`forge site provision`) rather than the free developer site, because Rovo is reportedly unavailable on free developer sites.
- 2026-11-27 (ADR-0004 detail): KVS transaction conditions only apply to Custom Entity Store records, so all versioned aggregates are entities with a top-level `version` attribute.
- 2026-11-27: Zod schemas moved from `contracts/` to `src/contracts/` and `src/platform/events/registry.ts`, so the Forge bundler includes them. `contracts/` keeps the human-readable docs.

- 2026-12-01: Deploys run from GitHub Actions (manual, development only) because of the local WAF block.
- 2026-12-01: Risk acceptance can only be recorded by ENG_MANAGER, never by the release creator (spec G2). Evidence submitter rules are listed in release-guard.md.
- 2026-12-01: Each approval satisfies one required role, so N roles need N distinct approvers.

- 2026-12-01: The on-site self-test found that the Forge entity `integer` type is 32-bit. Timestamps are now ISO strings. Entities were renamed, and the originals were kept as legacy because Forge forbids removing or retyping deployed entities (see platform-verification S2–S4).

- 2026-12-01: The product owner chose to keep the signed ingestion web trigger, accepting the loss of "Runs on Atlassian" eligibility (ADR-0006 addendum). Lint rule `MAJOR_VERSION_RULE` is approved in the deploy workflow.
- 2026-12-01: ADR-0009 processes ingestion synchronously and idempotently in the web trigger, instead of queueing first.
- 2026-12-01: Causes are confirmed or rejected by the IC or a service owner, and human decisions survive re-correlation.

- 2026-12-01: Stored configurations are upgraded on read (new fields get defaults; a missing `severityRules` gets the standard rules).

- 2026-12-01: Jira issues are created as the app (not the triggering user). Notifications use Jira's native assignment notifications (the notify API is deferred).

- 2026-12-02: **Site-found bug fixed (lost update).** Activating a stale configuration draft silently dropped a learned policy gate that had been activated in the meantime. Fixes:
  - drafts record their base version, and saving or activating a stale draft is refused (CONFLICT);
  - derived activations and successful activations discard the saved draft;
  - an activated proposal whose gate is missing can be re-applied.

## Known limitations
- **Upgrade (2026-12):**
  - Simulated telemetry only; recovery windows are real time.
  - Teamwork Graph node fields are unverified and data appears only with a connected dev tool.
  - Dashboard bounds: 500 incidents, 300 releases (`truncated` flag).
  - Incidents from before the upgrade are excluded from MTTA and MTTR.
  - Demo reset archives and never deletes.
- Escalation timers (C-5) are deferred.
- The configuration on the site predates response policies. Reload the NexaWork template to get them (setup guide Part 8).
- Infrastructure or health evidence for a shared dependency (e.g. Database Infrastructure) is attached to every open incident whose services depend on it. This is by design (impact propagation), but it can add noise when many incidents are open.
- Ingestion bursts are bounded by platform rate limits (no buffering queue in front of processing, ADR-0009).
- Evidence-ranking constants are fixed in code, not configurable (MVP).
- Jira-event-based incident detection (B-8) is deferred.
- Four legacy custom entities (orgconfig, audit, release, selftest) stay declared but unused (S4).
- UI tests are component-level (jsdom, mocked bridge), not browser end-to-end. The real site is checked manually.
- Recurrence history in Phase 2 comes only from the demo seed. Real postmortems feed it in Phase 5.
- Deployment events (DEPLOYING/MONITORING) arrive with the simulator in Phase 3.
- No backend invocation of Rovo. The agent is advisory and read-only. Its answer quality is measured manually (`docs/testing/ai-eval-report.md`), not guaranteed.
- The audit trail is tamper-evident at the application level only (hash chain planned for Phase 5).
- CES list queries are eventually consistent.
- The error codes for KVS conditional writes are unverified until the on-site self-test runs.
- The admin configuration editor is raw JSON in Phase 1. Forms are planned.
- The initial frontend chunk is 634 KB minified (186 KB gzip), mostly React and Atlaskit. Pages load on demand.
- Outbox events are pushed after commit. Until the reconciler exists (Phase 4), a failed push leaves the event in the outbox undelivered. Phase 1 has no side-effecting consumers, so nothing is lost functionally.

- 2026-12-07: Test users "Release Manager" (RELEASE_MANAGER) and "QA Tester" (QA, ENG_MANAGER, INCIDENT_COMMANDER) were added on the dev site. The site's approval policy now requires RELEASE_MANAGER + ENG_MANAGER for MEDIUM releases (the template default is RELEASE_MANAGER only).

- 2026-12-08: **Enterprise upgrade decisions.**
  - The requested states map onto the existing machine: MONITORING = VERIFYING, RESOLVED = RESTORED, REOPENED = automatic return to INVESTIGATING. No duplicate states.
  - Demo reset archives through a guarded, audited transition instead of purging, to keep the audit trail intact.
  - The agent does not query the Teamwork Graph; only the UI does.
  - `rovo:skill` and `rovo:mcp` were not adopted: they are Preview and need `app.rovo` metadata from 2027-01-05.
