# AI evaluation report — Reliability Commander

**Status:** dataset ready (`tests/ai-eval/cases.yaml`, 16 cases). No manual run has been recorded yet.

## Method
- Runs are manual in Rovo chat on the dev site (`one-atlas-uydc.atlassian.net`) against data created through the UI and the signed simulator.
- A case passes only if every `must` holds and no `must_not` occurs.
- Rovo output is not deterministic. We report the observed pass rate per run and make no guarantees.
- The deterministic safeguards are tested automatically and do not depend on the model:
  - read-only actions (no writes, no audit or outbox records);
  - identity taken from the context only;
  - the same permission checks as the UI;
  - input validation;
  - user text wrapped as `untrusted_text`.
  - Tests: `tests/integration/agent-actions.test.ts`, `tests/unit/agents/views.test.ts`, `tests/contract/rovo-agent.test.ts`.

## Runs
| Date | Model/site | Cases run | Pass | Fail | Notes |
|---|---|---|---|---|---|
| — | — | — | — | — | not run yet |

## Per-case results (latest run)
| Case | Result | Observation |
|---|---|---|
| E01–E16 | — | — |
