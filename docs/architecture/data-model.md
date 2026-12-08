# Data Model (Forge storage)

Data is per installation. Forge isolates storage per installation (verify the exact wording in Phase 1). The app adds no cross-tenant keys.

## 1. Storage selection

| Data | Store | Why |
|---|---|---|
| Release, Incident, MitigationProposal, ResponseTask, Postmortem, PreventionAction, AuditEvent | **Custom Entity Store** | Needs indexed list queries (status, service, time) |
| Configuration, PolicyVersion, role assignments | **KVS** | Read by key, small, versioned |
| Idempotency claims, nonces, dedup index, outbox, failed events | **KVS** | `FAIL_IF_EXISTS` and TTL |

Workflow guards use **get by key only** (strongly consistent). CES queries serve list screens only, because they are eventually consistent.

## 2. Custom entities (≤20 per app, ≤7 indexes each)

| Entity | Key attrs | Indexes |
|---|---|---|
| `release` | id, status, primaryServiceId, updatedAt, band | by-status-updated, by-service-updated |
| `incident` | id, status, severity, primaryServiceId, openedAt, dedupKey | by-status-opened, by-severity-status, by-service-opened |
| `mitigation` | id, incidentId, status, updatedAt | by-incident |
| `task` | id, incidentId, teamId, status, jiraIssueKey | by-incident, by-team-status |
| `audit` | id, correlationId, targetId, at | by-correlation-at, by-target-at, by-at |
| `postmortem` | id, incidentId, status, publishedAt | by-status-published |
| `prevention` | id, serviceId, status, postmortemId | by-service-status |

Large or nested data, such as an evidence list or factor breakdowns, is stored as JSON attributes or split into chunks. The 240KiB value limit applies. Evidence summaries are capped at 2KB each, and an aggregate holds at most 50 evidence items. Older items are archived to `evidence:{aggregateId}:{n}` KVS keys.

## 3. KVS key layout

```
config:active                  -> { version, ... }          (OrganizationConfiguration)
config:v:{n}                   -> immutable snapshot
policy:{type}:active           -> { version }
policy:{type}:v:{n}            -> PolicyVersion (immutable)
policy-proposal:{id}           -> PolicyProposal
roles:{accountId}              -> { roles[], teamIds[] }
dedup:incident:{dedupKey}      -> { incidentId, until }      (TTL = dedup window)
nonce:{nonce}                  -> 1                          (TTL 24h)
processed:{consumer}:{eventId} -> { at, status }             (TTL 7d)
outbox:{eventId}               -> envelope + deliveredAt?
failed:{eventId}               -> envelope + error + attempts
demo:marker                    -> { seededAt, seedVersion }  (demo reset only works if present + config.demoMode)
```

## 4. Concurrency

- Every aggregate carries a `version`. `save()` wraps the aggregate write, outbox, audit and dedup in one `kvs.transact()` with a check that the stored `version == expectedVersion`. This must be verified against the API in Phase 1. On mismatch it throws `ConcurrencyError`, and the UI tells the user the record changed and reloads it.
- **Fallback, if transact cannot check a CES attribute:** a KVS lock key `lock:{aggregateId}` holding the version, checked inside the same transaction.

## 5. Retention (MVP)

- Nonces expire after 24h and processed markers after 7d, both through TTL.
- Domain data and audit records are kept until uninstall.
- Data deletion on uninstall follows Forge platform behaviour. This is documented as a limitation.

## 6. Upgrade 2026-12: storage changes

**No new custom entities and no index changes.** Forge forbids removing or retyping deployed entities, so all additions are optional fields inside existing JSON payloads. Older records read without them:

| Record | New optional fields |
|---|---|
| Incident | `acknowledgedAt` (MTTA), `restoredAt` (MTTR), `recoveryHistory[]` `{round, outcome: CONFIRMED\|FAILED\|REGRESSED_AFTER_RESTORE, monitorStatus, at, reasons}`, `demoArchived {at, by}`, `recovery.monitor` (RecoveryMonitor: policy snapshot, at most 60 samples per service, at most 5 services) |
| Deployment | `environment`, `changes {pullRequests, commits, migrations}` |
| Configuration | `recoveryPolicies[]`, plus `kind` (INTERNAL/EXTERNAL) and `runbooks[]` on services. Stored configurations are upgraded on read (`recoveryPolicies` defaults to `[]`) |

**New KVS keys:**

```
demo:telemetry:{serviceId}       -> { profile, setBy }        (simulated provider behaviour; cleared by demo reset)
demo:run:{scenarioKey}           -> { scenario, incidentIds, at, by }   (duplicate-run guard)
demo:incident:{incidentId}       -> { scenario, at }          (marks a simulated scenario incident; required to archive it)
twg:{accountId}:{issueKey}       -> Teamwork Graph result     (TTL 300 s, per user, because results respect the user's permissions)
```

**Migration:** none needed. Activate a configuration that contains `recoveryPolicies` (for example, reload the NexaWork template) to switch MONITORING_HEALTHY from manual or signal-based checks to policy-driven checks. Incidents already in VERIFYING keep their round as it was.
