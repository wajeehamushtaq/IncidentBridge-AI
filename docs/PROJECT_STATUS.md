# Project Status

**Last updated:** 2026-11-26. **Current phase:** 0 (Discovery & Specifications), complete and awaiting review.
**Deadline:** Codegeist 2026, Dec 22, 2026, 12:00pm PST (unverified; confirm it on Devpost).

## Phase tracker
| Phase | Target dates | Status |
|---|---|---|
| 0 Specifications | Nov 26–27 | ☑ Delivered for review |
| 1 Foundation | Nov 28–30 | ☐ Blocked on F-1 (dev site + Rovo) |
| 2 ReleaseGuard | Dec 1–4 | ☐ |
| 3 Incident Intelligence | Dec 5–8 | ☐ |
| 4 Orchestration + Mitigation | Dec 9–12 | ☐ |
| 5 Recovery, Audit, Learning | Dec 13–15 | ☐ |
| 6 Rovo | Dec 16–17 | ☐ |
| 7 Hardening | Dec 18–19 | ☐ |
| 8 Submission | Dec 20–21 | ☐ |

## Feature status
Legend: **Implemented** (works on the dev site) / **Simulated** (labelled stand-in) / **Planned**.

| Feature | Status |
|---|---|
| All modules A–H, Rovo agent | Planned |
| Monitoring/CI/QA sources | Planned as **Simulated** (signed simulator) |
| Confluence publishing | Deferred (stretch) |

## Blockers
1. **No Atlassian site yet.** The plan is a Forge demo site via `forge site provision`, because it reportedly includes Rovo; the free developer site is the fallback. Step-by-step guide: `docs/setup/getting-started.md`. This blocks F-11 and every real-site verification.
2. **Local default Node v26.5.0** is rejected by the Forge CLI. The fix is in the same guide (Part 1).
3. ~~Codegeist rules unverified~~. **Resolved 2026-11-27.** The user supplied the official rules PDF. See `docs/architecture/platform-verification.md`.

## Decisions log
- 2026-11-27: Target the "Apps for Software Teams" category plus the "Best Agents – Rovo" bonus. Both are confirmed eligible under the official rules.
- 2026-11-27: GitHub remote `origin` = github.com/wajeehamushtaq/IncidentBridge-AI (private, empty). Nothing pushed yet.
- 2026-11-27: Judging penalises "a single hardcoded demo path". The demo must work from configuration, and judges must be able to create their own releases and incidents, not just replay the seed.
- The installation link needs a production deploy, which requires the user's explicit approval (Phase 8).

## Known limitations (design-level)
- There is no backend invocation of Rovo. The agent is advisory and read-only.
- The audit trail is tamper-evident at the application level only.
- CES list queries are eventually consistent.
- The KVS transaction condition syntax still needs verification (ADR-0004 is Proposed).
- E2E tests run against a mocked bridge. Real-site checks are manual.
