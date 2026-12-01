# Event-Driven Architecture

## 1. Envelope (schema `contracts/events/envelope.ts`, v1)

```ts
{
  eventId: string;          // UUID v4
  type: string;             // e.g. "IncidentDeclared"
  schemaVersion: number;    // per event type, starts at 1
  aggregateType: string;    // "Incident"
  aggregateId: string;
  aggregateVersion: number; // version after the change → ordering
  occurredAt: string;       // ISO-8601 UTC
  correlationId: string;    // stays the same across a whole flow (e.g. one incident)
  causationId?: string;     // eventId or commandId that caused this
  actor?: { type: "user" | "system" | "simulator"; accountId?: string };
  payload: unknown;         // validated by the per-type Zod schema
}
```

## 2. Delivery model

```mermaid
sequenceDiagram
  participant UC as Use case
  participant S as Storage (transact)
  participant Q as Forge Queue
  participant C as Consumer
  participant J as Jira
  UC->>S: save aggregate (version check) + outbox[evt] + audit
  UC->>Q: push(evt)  (best effort)
  Q-->>C: deliver (at least once)
  C->>S: set processed:{consumer}:{eventId} FAIL_IF_EXISTS
  alt already processed
    C-->>Q: ack (no-op)
  else first time
    C->>J: side effect with idempotency key
    C->>S: mark outbox delivered
  end
  Note over C: on error → InvocationError(retryAfter), after N attempts → failed-events store
```

- **Outbox:** the event is written in the same transaction as the state change. Pushing it to the queue happens afterwards. The `reconcile` scheduled trigger re-pushes outbox entries older than 5 min that have no `deliveredAt`.
- **Idempotency:**
  - Consumers claim `processed:{consumer}:{eventId}` with `FAIL_IF_EXISTS`. A claim with a stale `inProgress` marker (>15 min) may be re-taken.
  - Jira side effects use domain idempotency keys, for example the `ResponseTask.idempotencyKey`. Before creating an issue, the consumer re-reads the task. If `jiraIssueKey` is already set, it skips the call.
- **Out-of-order events:**
  - Consumers compare `aggregateVersion` with their last-seen version per aggregate and discard stale events.
  - State-dependent side effects re-load the aggregate rather than trusting the payload.
- **Retries:**
  - Transient errors (Jira 429/5xx, storage throttle) throw `InvocationError` with `retryAfter`, with backoff based on the attempt count in `retryData`.
  - After 5 attempts, or on a non-retryable error (validation, 4xx), the event is written to `failed-events/{eventId}` with the reason, and processing stops.
  - Admins can see failed events and replay them.
- **Ingestion (web trigger):**
  1. Verify the HMAC.
  2. Check the timestamp window.
  3. Claim the nonce (`FAIL_IF_EXISTS`, TTL 24h).
  4. Validate with Zod.
  5. Compute a dedup key from source, alertId and fingerprint.
  6. Return `202`.
  7. Enqueue an `IngestionReceived` event for processing.

  Duplicates return `200 {"duplicate":true}`.

## 3. Event catalogue (v1)

| Event | Producer | Consumers / side effects | Idempotency key |
|---|---|---|---|
| ReleaseCandidateCreated | release.create | audit only | eventId |
| ReleaseRiskAssessed | risk.assess | audit, UI | releaseId+evidenceHash |
| ReleaseApprovalRequested | release.requestApproval | Jira comment on linked issue (optional) | eventId |
| ReleaseEvidenceAdded | release.addEvidence | audit; later phases may notify | evidenceId |
| ReleaseApprovalRecorded | release.approve (partial) | audit | releaseId+version |
| ReleaseApproved | release.approve | audit | releaseId+version |
| ReleaseRejected / ReleaseCancelled | release.reject / release.cancel | audit | releaseId+version |
| ReleaseBlocked | risk.assess / release.approve | audit | releaseId+version |
| DeploymentStarted / Completed / Failed | ingest (simulator) | release state; Completed opens the correlation window | deploymentId+type |
| MonitoringAlertReceived | ingest | incident.declareOrMerge | source+alertId |
| IncidentDeclared | incident.declare | orchestration.planTasks, correlation.run | incidentId |
| IncidentTriaged | incident.triage | orchestration (severity-dependent tasks) | incidentId+version |
| IncidentEvidenceAdded | incident.addEvidence | evidence ranking; mitigation approval invalidation | evidenceId |
| ResponseTaskAssigned | orchestration | **create Jira issue + link** | task.idempotencyKey |
| ResponseTaskAcknowledged | reconcile (Jira status) | audit | taskId+status |
| MitigationProposed | mitigation.propose | audit | proposalId |
| MitigationApproved / Rejected | mitigation.decide | create the Jira execution task when the proposal is fully approved | proposalId+version |
| MitigationExecuted | mitigation.recordExecution | recovery check `MITIGATION_EXECUTED` | proposalId |
| RecoveryEvidenceReceived | recovery.submit / ingest | readiness recompute | evidenceId |
| RecoveryVerificationFailed | recovery | incident.reopen | incidentId+version |
| ServiceRestored | recovery.confirm | incident status RESTORED; postmortem draft | incidentId |
| IncidentClosed / IncidentReopened | incident | audit; reopen invalidates recovery | incidentId+version |
| PostmortemPublished | learning | prevention tasks in Jira; recurrence index update | postmortemId |
| PreventiveActionCreated / Completed | learning / reconcile | risk enrichment index | actionId+status |
| PolicyActivated | policy.activate | config cache bust; audit | policyId+version |
| IncidentClassified | incident commands / ingestion / recorrelate | audit, dashboards; Rovo context (Phase 6) | incidentId+version |
| IncidentInvestigationStarted, IncidentCauseDecided | incident commands | audit | incidentId+version |
| DeploymentRolledBack, ReleaseDeploymentStateChanged | ingestion (DeploymentEvent) | release state; audit | deploymentId+version |

## 4. Failure behaviour summary

| Failure | Behaviour |
|---|---|
| Jira unavailable | Retry with backoff. The task stays `PENDING_CREATE` and the UI shows "Jira sync pending" |
| Duplicate delivery | No-op through the processed marker |
| Consumer crash mid-way | Reprocessing is safe because side effects check domain state first |
| Schema-invalid event | Sent to failed-events with no retry |
| Stale event (old aggregateVersion) | Discarded and logged at debug level |
