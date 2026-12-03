# Prioritized Backlog

- **Priority:** P0 means the demo loop depends on it. P1 is important. P2 is a stretch goal.
- **Estimates:** ideal days (d).
- **Status:** ☐ planned, ◐ in progress, ☑ done.

## Phase 1 — Foundation (Nov 28–30, ~3d)
| ID | Item | Pri | Est | Spec |
|---|---|---|---|---|
| F-1 ☑ | Prerequisite: demo site `one-atlas-uydc` (Rovo TBC on site); Node 24 via nvm | P0 | — | — |
| F-2 ☑ | Scaffold the Forge app (Custom UI template), manifest with `nodejs24.x`, globalPage and adminPage | P0 | 0.5 | ADR-0002/8 |
| F-3 ☑ | TypeScript strict, ESLint (boundary rules), Prettier, Vitest with coverage thresholds | P0 | 0.5 | test-strategy |
| F-4 ☑ | GitHub Actions CI: typecheck, lint, tests, gitleaks | P1 | 0.25 | test-strategy |
| F-5 ☑ | Shared kernel: Result type, errors, ports, Clock, IdGen, ActorContext | P0 | 0.25 | system-architecture |
| F-6 ☑ | Workflow engine (generic, table-driven). **TDD** | P0 | 0.5 | workflows/* |
| F-7 ☑ | Permission matrix + authorization service + Jira-admin bootstrap. **TDD** | P0 | 0.5 | administration |
| F-8 ☑ | Config schema (Zod) + semantic validation + versioned activation | P0 | 0.5 | administration |
| F-9 ☑ | Forge storage adapters (KVS/CES), transact-based save. **Verify the transactions API** | P0 | 0.5 | ADR-0003/4 |
| F-10 ☑ | Event envelope, registry, outbox, consumer with dedup | P0 | 0.5 | event-architecture |
| F-11 ☑ | Deploy to the dev site, install, verify `me.get` round trip and `rovo.isEnabled()` | P0 | 0.25 | — |

## Phase 2 — ReleaseGuard (Dec 1–4, ~4d)
| ID | Item | Pri | Est |
|---|---|---|---|
| A-1 ☑ | Release aggregate + transitions. **TDD** | P0 | 0.5 |
| A-2 ☑ | Risk engine v1 (factors, unknown penalty, bands). **TDD** | P0 | 1 |
| A-3 ☑ | Gate/policy evaluation, override rules. **TDD** | P0 | 0.5 |
| A-4 ☑ | Approval with SoD and invalidation on evidence change | P0 | 0.5 |
| A-5 ☑ | Release resolvers + contracts | P0 | 0.5 |
| A-6 ☑ | Release workspace UI (list, detail, factors, gates, approve) with all UI states | P0 | 1 |
| A-7 ☑ | Jira issue-key validation (asUser) | P1 | 0.25 |

## Phase 3 — Incident Intelligence (Dec 5–8, ~4d)
| ID | Item | Pri | Est |
|---|---|---|---|
| B-1 ☑ | Incident aggregate + transitions. **TDD** | P0 | 0.5 |
| B-2 ☑ | Ingestion web trigger: HMAC, nonce, Zod | P0 | 0.5 |
| B-3 ☑ | Dedup + merge | P0 | 0.5 |
| B-4 ☑ | Deployment correlation + classification + evidence ranking. **TDD** | P0 | 1 |
| B-5 ☑ | Simulator script | P0 | 0.25 |
| B-6 ☑ | Incident workspace UI | P0 | 1 |
| B-7 ☑ | Deployment events update release state (DEPLOYING/MONITORING) | P1 | 0.25 |
| B-8 | Jira-event incident detection | P2 | — |

## Phase 4 — Orchestration + Mitigation (Dec 9–12, ~4d)
| ID | Item | Pri | Est |
|---|---|---|---|
| C-1 ☑ | Response planning (pure) + idempotency keys. **TDD** | P0 | 0.5 |
| C-2 ☑ | JiraGateway adapter: create, link, search; error mapping | P0 | 0.75 |
| C-3 ☑ | Task consumer + reconcile scheduled trigger | P0 | 0.75 |
| C-4 ☑ | Blocker computation + UI | P1 | 0.5 |
| D-1 ☑ | Mitigation aggregate, approvals, expiry, invalidation. **TDD** | P0 | 0.75 |
| D-2 ☑ | Mitigation UI + Jira execution task | P0 | 0.75 |
| C-5 | Escalation deadline flags | P2 | — |

## Phase 5 — Recovery, Audit, Learning (Dec 13–15, ~3d)
| ID | Item | Pri | Est |
|---|---|---|---|
| E-1 ☑ | Readiness engine + RecoveryGuard flows. **TDD** | P0 | 0.75 |
| E-2 ☑ | Recovery workspace UI | P0 | 0.5 |
| F-A ☑ | Audit hash chain + timeline UI | P0 | 0.5 |
| G-1 ☑ | Postmortem draft/publish + prevention Jira tasks | P0 | 0.5 |
| G-2 ☑ | Similarity, recurrence, risk enrichment (closes the loop). **TDD** | P0 | 0.5 |
| G-3 ☑ | Policy proposals + admin activation | P1 | 0.25 |
| H-1 | Admin workspace UI (config editor sections, validate/activate, failed events) | P0 | (spread over phases 2–5) |
| G-4 | Confluence publishing | P2 | — |

## Phase 6 — Rovo (Dec 16–17, ~2d)
| ID | Item | Pri | Est |
|---|---|---|---|
| R-1 ☑ | Agent module + prompt | P0 | 0.25 |
| R-2 ☑ | 8 GET actions reusing the queries, with authz | P0 | 0.75 |
| R-3 ☑ | "Ask Commander" button through `rovo.open` | P1 | 0.25 |
| R-4 ◐ (dataset done; manual run pending) | AI eval dataset + manual run + report | P0 | 0.75 |

## Phase 7 — Hardening (Dec 18–19, ~2d)
Full suites, security review, quota sanity check, clean-site install test, accessibility pass, trace report, dashboard trends computed from recorded events.

## Phase 8 — Submission (Dec 20–21, ~2d)
- Demo seed polish.
- Hackathon docs: install guide, demo guide, judge instructions, limitations, roadmap, slide outline, Devpost text.
- Screenshots and a demo video under 5 minutes.
- Distribution link and the submission checklist.

## Deferred (post-hackathon)
- Confluence publishing.
- Jira notify API.
- Escalation timers.
- JSM support.
- Rovo write actions with confirmation.
- Real CI/monitoring connectors.
- Retention automation.
- Marketplace listing.
- Multi-project mappings.
- Rich analytics.
