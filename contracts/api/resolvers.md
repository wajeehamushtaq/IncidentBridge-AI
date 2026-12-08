# Resolver Contracts (v1)

These are implemented as Zod schemas in `contracts/api/*.ts` (Phase 1+). This document is the API-first source of truth.

**Envelope:**

```ts
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string; reasons?: string[]; field?: string } };
```

- Every input schema uses `.strict()`.
- Every command that changes state requires `expectedVersion: number`.
- No input carries an actor, role or tenant identifier.

| Resolver | Input | Output | Roles |
|---|---|---|---|
| `me.get` | `{}` | `{accountId, roles[], teamIds[], isJiraAdmin, demoMode, rovoEnabled?}` | any |
| `dashboard.get` | `{from, to (YYYY-MM-DD, inclusive, ≤366 days), severities[], serviceId?, teamId?, environment?, origin: ALL\|SIMULATED\|NOT_SIMULATED}` | `ReliabilityReport` (see *Upgrade 2026-12* below) | any role |
| `release.create` | `{name, serviceIds[], jiraIssueKeys[], changeProfile, plannedWindow?, tags[]}` | `Release` | RELEASE_MANAGER, DEVELOPER |
| `release.list` | `{status?, cursor?, limit≤50}` | `Paged<ReleaseSummary>` | VIEWER+ |
| `release.get` | `{releaseId}` | `ReleaseView` (with assessment, gates, warnings, timeline) | VIEWER+ |
| `release.addEvidence` | `{releaseId, expectedVersion, evidence: EvidenceInput}` | `ReleaseView` | DEVELOPER, QA, RELEASE_MANAGER |
| `release.submitForAssessment` | `{releaseId, expectedVersion}` | `ReleaseView` | RELEASE_MANAGER, DEVELOPER |
| `release.approve` / `release.reject` | `{releaseId, expectedVersion, reason?}` | `ReleaseView` | per approval policy |
| `release.cancel` | `{releaseId, expectedVersion, reason}` | `ReleaseView` | creator, RELEASE_MANAGER |
| `incident.declare` | `{title, serviceIds[], severity, description}` | `IncidentView` | any responder role |
| `incident.list` / `incident.get` | as above | `Paged<IncidentSummary>` / `IncidentView` | VIEWER+ |
| `incident.triage` | `{incidentId, expectedVersion, severity, commanderAccountId}` | `IncidentView` | INCIDENT_COMMANDER, OPS |
| `incident.addEvidence` | `{incidentId, expectedVersion, evidence}` | `IncidentView` | responders |
| `incident.confirmCause` / `rejectCause` | `{incidentId, expectedVersion, causeId, note}` | `IncidentView` | INCIDENT_COMMANDER, service owner |
| `incident.reopen` / `close` | `{incidentId, expectedVersion, reason}` | `IncidentView` | INCIDENT_COMMANDER |
| `mitigation.propose` | `{incidentId, type, description, riskNote, evidenceRefs[]}` | `Mitigation` | DEVOPS, DEVELOPER, INCIDENT_COMMANDER |
| `mitigation.approve` / `reject` | `{mitigationId, expectedVersion, reason?}` | `Mitigation` | per mitigation policy |
| `mitigation.startExecution` / `recordExecution` | `{mitigationId, expectedVersion, outcome?, evidence?}` | `Mitigation` | DEVOPS, service owner |
| `recovery.get` | `{incidentId}` | `RecoveryView` (checks, missing, allowedActions[]) | VIEWER+ |
| `recovery.submitEvidence` | `{incidentId, expectedVersion, requirementId, evidence}` | `RecoveryView` | per requirement |
| `recovery.confirmRestoration` | `{incidentId, expectedVersion}` | `IncidentView` | INCIDENT_COMMANDER |
| `postmortem.generateDraft` / `update` / `publish` | `{incidentId}` / `{postmortemId, expectedVersion, patch}` / `{postmortemId, expectedVersion}` | `Postmortem` | INCIDENT_COMMANDER, ENG_MANAGER |
| `audit.list` | `{correlationId? , targetId?, cursor?}` | `Paged<AuditEvent>` | VIEWER+ (target-scoped), ADMIN (global) |
| `config.getDraft` / `saveDraft` / `validate` / `activate` | — / `{draft}` / `{}` / `{expectedVersion}` | config / `ValidationResult` | ADMIN (or Jira admin at bootstrap) |
| `policyProposal.list` / `activate` / `reject` | — / `{proposalId}` | `PolicyProposal` | ADMIN |
| `ops.failedEvents.list` / `replay` | — / `{eventId}` | — | ADMIN |
| `demo.seedHistory` | `{}` | summary | ADMIN + demoMode |

## Upgrade 2026-12: new resolvers

Every input is a strict Zod schema in `src/contracts/resolvers.ts` or `src/contracts/dashboard.ts`. The caller always comes from the Forge invocation context; `cloudId` also comes from the context, never from the payload.

| Resolver | Input | Output | Roles | Status |
|---|---|---|---|---|
| `recovery.collectTelemetry` | `{incidentId}` | `{result: {accepted, status, effect}, view: IncidentView}` | responder roles | Implemented. The provider is **Simulated** (demo mode only) |
| `context.get` | `{incidentId}` | `ContextGraphView` `{nodes, edges, impact, answers, sources[], generatedAt}` | any role (plus incident read) | Implemented. The Teamwork Graph source is implemented but **not verified on the site** |
| `dashboard.get` | see above | `ReliabilityReport` `{incidents, mtta, mttr, affectedServices, changeFailureRate, releasesBlockedByPolicy, recoverySuccessRate, reopenedAfterRegression, crossTeam, dataOrigin, truncated, options, generatedAt, configVersion}`. Every metric is `{value \| null, unit, n, definition}` | any role | Implemented |
| `demo.listScenarios` | `{}` | `{scenarios: [{key, label, title, description, expected[], lastRun: {at, incidentIds, open[]} \| null}]}` | ADMIN | Implemented |
| `demo.runScenario` | `{scenario}` (7 keys) | `{scenario, incidentIds, results}`. `PRECONDITION_FAILED` (audited) while the previous run of the same scenario is open | ADMIN + demoMode | Implemented (**Simulated** events) |
| `demo.reset` | `{}` | `{archived[], failed[], telemetryProfilesReset, kept}` | ADMIN + demoMode | Implemented |
| `demo.getTelemetryProfiles` / `demo.setTelemetryProfile` | `{}` / `{serviceId, profile: RECOVERING\|REGRESSING\|NOT_RECOVERING}` | profiles / `{serviceId, profile}` | ADMIN + demoMode | Implemented (**Simulated**) |

### Rovo actions (functions behind the `action` modules, all GET)

| Action key | Input | Returns |
|---|---|---|
| `get-incident-context` (upgraded) | `incidentId?` | Facts, hypotheses, deployments, context graph answers, recovery monitor, the last 10 timeline entries; without an id, the open incidents |
| `explain-root-cause` | `incidentId` | Hypotheses with supporting and contradicting evidence, unknowns, next diagnostic steps, who may confirm |
| `generate-response-plan` | `incidentId` | Steps for six roles, each with `requiresAuthorization` and the permission |
| `explain-release-gate` | `releaseId?` | Gates, blocking reasons, missing evidence, approvers excluding the creator, roles without an eligible approver |
| `summarize-postmortem` | `incidentId` | Draft or published summary; root cause `UNKNOWN` unless a person confirmed it |

`allowedActions[]` in views is computed server-side by the permission matrix. The UI uses it only to decide which buttons to show. The server checks every call again.

---

# Ingestion Contract (web trigger `ingest`, v1)

`POST {webtriggerUrl}`

**Headers:**
- `Content-Type: application/json`
- `X-IB-Timestamp: <unix seconds>`
- `X-IB-Nonce: <uuid>`
- `X-IB-Signature: sha256=<hex>`

**Body:**

```json
{ "schemaVersion": 1, "type": "MonitoringAlert|DeploymentEvent|QaResult|MitigationResult|HealthSignal",
  "source": "SIMULATOR", "id": "<sender-unique id>", "occurredAt": "<ISO>", "data": { ... } }
```

| type | data | Status |
|---|---|---|
| MonitoringAlert | `{alertId, fingerprint?, service, signal: "error_rate"\|"latency"\|"availability"\|"infra", value, threshold, status: "FIRING"\|"RESOLVED", summary}` | Implemented (Phase 3) |
| DeploymentEvent | `{deploymentId, releaseId?, service, phase: "STARTED"\|"COMPLETED"\|"FAILED"\|"ROLLED_BACK", version}` | Implemented (Phase 3) |
| HealthSignal | `{service, healthy, summary?}` | Implemented (Phase 3). Attached as evidence to open incidents |
| EvidenceEvent | `{service, kind: "INFRA_EVENT"\|"VENDOR_STATUS"\|"METRIC"\|"LOG_EXCERPT", summary}` | Implemented (Phase 3) |
| MitigationResult | `{mitigationId, outcome: "SUCCESS"\|"FAILURE", summary}` | Implemented (Phase 4). Accepted only while the mitigation is EXECUTING, otherwise ignored |
| QaResult | `{suiteId, kind: REGRESSION\|LOAD_TEST\|SMOKE, passed, total, failed, incidentId? \| releaseId?}` | Implemented (Phase 5) |
| MetricSample | `{service, provider (slug), metrics: {error_rate_5xx_pct?, latency_p95_ms?, latency_p99_ms?, cpu_pct?, memory_pct?, queue_lag_seconds?, availability_pct?, synthetic_check_pass_pct?}}`, at least one metric | Implemented (upgrade 2026-12). Feeds the recovery monitor of incidents in VERIFYING (or RESTORED within the watch window). Duplicates (same envelope id) and out-of-order samples give the same decision |

DeploymentEvent (upgrade 2026-12) also accepts optional fields:
- `environment`: `production` \| `staging` \| `development` (absent = production).
- `changes`: `{pullRequests[≤10] {id, title, url? (https), author?, repository?}, commits[≤20] {sha, message}, migrations[≤5] {id, description, reversible}}`.

All text is sanitized and treated as untrusted.

Envelope: `{schemaVersion: 1, type, source: "SIMULATOR", id (sender-unique, used for dedup), occurredAt, data}`. Strict: unknown fields are rejected.

**Responses:**
- `202 {"status":"accepted", "type", "incidentId"?, "merged"?}`
- `200 {"status":"duplicate"|"ignored", ...}`
- `400 {"error":"VALIDATION_ERROR", "issues":[...]}`. Issues are returned only after authentication succeeds.
- `401 {"error":"UNAUTHENTICATED"}` for a bad signature, a stale timestamp or a replayed nonce. The failure is audited.
- `405`, `413`, `503 {"error":"NOT_CONFIGURED"}` (no signing secret, fail closed)
- `409 {"error":"NOT_CONFIGURED"}` when no configuration is active
- `500 {"error":"RETRY"}`

Processing is synchronous and idempotent (ADR-0009).
