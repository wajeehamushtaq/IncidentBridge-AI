# Testing Strategy

## 1. Pyramid and tools

| Layer | Tool | Location | Runs in CI | Notes |
|---|---|---|---|---|
| Unit (domain, policy, workflow, authz) | Vitest | `tests/unit` | Yes | Pure TS, no mocks needed. **TDD: tests are written first** |
| Integration (use cases + in-memory adapters) | Vitest | `tests/integration` | Yes | In-memory repos, fake JiraGateway, fake Queue, fixed Clock |
| Adapter tests (Forge adapters) | Vitest + `vi.mock('@forge/kvs' / '@forge/api')` | `tests/integration/adapters` | Yes | Check request shapes and error mapping (429/5xx/404) |
| Contract | Vitest + Zod | `tests/contract` | Yes | Valid and invalid fixtures for every ingestion type, event and resolver I/O |
| Security | Vitest | `tests/security` | Yes | HMAC, replay, IDOR, escalation, SoD, strict payloads, injection strings. `resolver-authz.test.ts` calls **all** resolvers through the real resolver module as unauthenticated and role-less callers |
| Reliability | Vitest | `tests/reliability` | Yes | Duplicates, out-of-order events, concurrent saves, retries, partial failure |
| UI + accessibility | Vitest + jsdom + Testing Library, mocked `@forge/bridge`, axe-core (WCAG 2.1 A/AA) | `static/frontend/tests` | Yes | **Changed in Phase 7:** component-level page tests instead of Playwright (faster, no browser in CI). Colour contrast cannot be computed in jsdom; it relies on Atlaskit design tokens |
| Real-site verification | Manual checklist | `docs/testing/site-checklist.md` | No | Run on the dev site per phase. Results recorded with the date |
| AI evaluation | Manual rubric | `tests/ai-eval` | No | See the Rovo spec |

**Honesty rule:** mocked tests are reported as mocked. Real-site results appear only in the checklist report.

## 2. Coverage targets
- At least 90% **branch** coverage on `src/platform/{policy,workflow,authorization}`, `src/modules/risk/domain` and `src/modules/recovery/domain`. Vitest enforces this with per-directory thresholds.
- At least 75% lines overall in `src/`. UI coverage is not gated.
- Coverage alone does not prove correctness. Every acceptance criterion has a named test.

## 3. Traceability
Each test name begins with its spec ID, e.g. `it('FR-A3/AC-2 unknown QA contributes penalty', ...)`. `scripts/trace.ts` (Phase 7) lists acceptance criteria that have no test.

## 4. Scenario-to-test mapping

| Scenario | Integration test | E2E |
|---|---|---|
| 1 Prevented release | `release-flow.test.ts` | `release-blocked.spec.ts` |
| 2 Deployment P1 | `incident-p1-flow.test.ts` | `incident-flow.spec.ts` |
| 3 Infra incident | `correlation-infra.test.ts` | — |
| 4 Insufficient evidence | `classification.test.ts` | — |
| 5 Governance | `security/*.test.ts` | `forbidden-approval.spec.ts` |
| 6 Duplicates | `reliability/dedup.test.ts` | — |
| Loop (G → A) | `learning-loop.test.ts` | `learning-loop.spec.ts` |

## 5. CI (GitHub Actions, Phase 1)
`npm ci`, then `typecheck`, `lint`, `test:coverage` (fails below the thresholds), `forge lint` (when a token is configured), gitleaks, and the Playwright e2e suite.

## 6. Reporting
`docs/testing/test-report.md` is regenerated at each phase end from the actual runs. It records the date, the commit, pass/fail counts and coverage. Results are never written by hand.

## 7. Upgrade 2026-12: end-to-end flows

The E2E tests run the **real** application services on in-memory platform adapters (`tests/support/harness.ts`, wired like `src/integrations/forge/composition.ts`). Only storage, queue, Jira and the clock are fakes.

| # | Flow | Test |
|---|---|---|
| 1 | Deployment regression → rollback approval → recovery → resolution | `tests/e2e/demo-scenarios.test.ts` (Scenario A), `tests/e2e/recovery-verification.test.ts` |
| 2 | DB migration → investigation → release gate | `tests/e2e/demo-scenarios.test.ts` (Scenario B) |
| 3 | Dependency outage → graph → coordination → recovery | `tests/e2e/demo-scenarios.test.ts` (Scenario C) |
| 4 | Unauthorized user approving a mitigation | `tests/e2e/demo-scenarios.test.ts`, `tests/security/separation-of-duties.test.ts` |
| 5 | Creator approving their own release | `tests/e2e/ai-governance.test.ts` |
| 6 | Failed recovery reopening | `tests/e2e/recovery-verification.test.ts` (E2E 6) |
| 7 | AI attempting to bypass approval | `tests/e2e/ai-governance.test.ts` (E2E 7) |

Other new suites:
- `tests/unit/agents/advisor.test.ts`;
- `tests/unit/modules/{recovery,context,reporting}`;
- `tests/integration/context-graph.test.ts`;
- `tests/e2e/reliability-dashboard.test.ts`;
- UI suites `static/frontend/tests/{recovery-monitor,context-graph,dashboard}.test.tsx`, each with an axe check.

**Run:** `npm test` (backend), `npm run frontend:test` (UI), `npm run verify` (everything, same as CI). The browser-level check of the real site is manual (judge guide).
