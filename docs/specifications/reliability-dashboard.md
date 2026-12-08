# Spec D1: Reliability Impact Dashboard

**Status:** Implemented (local, covered by tests). Not yet deployed to the dev site.
**Where:** Jira → Apps → IncidentBridge AI → **Reliability impact** tab. Resolver `dashboard.get` (any IncidentBridge role).
**Code:**
- `src/modules/reporting/domain/metrics.ts` (pure);
- `src/modules/reporting/application/reporting-service.ts`;
- `src/contracts/dashboard.ts`;
- `static/frontend/src/pages/Dashboard.tsx`.

## Principles
1. **Only recorded data.** Metrics come from incidents, releases, deployments and Jira response tasks stored by IncidentBridge. The dashboard has no baselines, no targets and no "improved by X%" claims, because there is no before/after data to support them.
2. **Unknown is not zero.** A metric without data returns `value: null` and shows **Unknown**.
3. **Checkable.** Every metric returns its `definition` and its sample size `n`.
4. **Simulated data is labelled.** The view counts simulated incidents and shows an "Includes simulated data" label and notice. The `origin` filter can show only simulated data or exclude it. Simulated means created from an ingested alert (all ingestion sources in this app are the labelled simulator) or by an in-app demo run.
5. **Bounded and honest about it.** At most 500 incidents, 300 releases, 300 tasks per status and 100 deployments per service (most recently updated first). If more exist, `truncated: true` and a "Partial data" warning appear.

## Metrics
| Metric | Definition |
|---|---|
| Incidents, open, P1–P4, P1+P2 | Incidents detected in the range, after the filters |
| MTTA | Mean of (first triage − detection), over acknowledged incidents |
| MTTR | Mean of (restoration confirmed by the IC − detection), over restored incidents. **Demo-reset archives are excluded** (they are closed without restoration) |
| Affected services | Incidents per observed service |
| Change failure rate | (Deployments FAILED, ROLLED_BACK, or **confirmed by a person** as an incident cause) ÷ completed deployments. Suspected causes are reported separately and are not counted as failures (correlation is not causation) |
| Releases blocked by policy | Releases whose **latest assessment** decision is BLOCKED ÷ assessed releases, plus the mandatory gates that blocked them (FAIL or UNKNOWN) |
| Recovery success rate | Verification rounds ending in a confirmed restoration ÷ all decided rounds (confirmed, failed, regressed after restore) |
| Reopened after regression | Incidents reopened automatically by a post-restore regression; also the total number reopened |
| Cross-team activity | Jira response tasks, teams per incident, mean task time-to-acknowledge, per-team tasks, acknowledged and done |

## Filters
- `from` and `to`: calendar days in UTC; `to` is inclusive; at most 366 days.
- Date fields used: incidents by `detectedAt`, releases by `createdAt`, deployments by completion time.
- `severities[]`.
- `serviceId`.
- `teamId`: incidents on services owned by the team, releases touching them, and tasks assigned to the team.
- `environment`: **deployments only**, because incidents carry no environment.
- `origin`: ALL, SIMULATED or NOT_SIMULATED.

## Limitations
- Incidents stored before this upgrade have no `acknowledgedAt` or `restoredAt`, so they are excluded from MTTA and MTTR (`n` shows this).
- Release status uses the latest assessment only. A release that was blocked and later unblocked counts as not blocked.
- Index queries are eventually consistent, so a record written seconds ago may be missing.

## Tests
- `tests/unit/modules/reporting/metrics.test.ts`: definitions, Unknown handling, filters, change failure rate, blocked releases, recovery, cross-team, input contract.
- `tests/e2e/reliability-dashboard.test.ts`: real lifecycle data, demo-reset exclusion, authorization.
- `static/frontend/tests/dashboard.test.tsx`: rendering, Unknown, simulated label, filters, accessibility (axe).
