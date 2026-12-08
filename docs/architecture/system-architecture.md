# System Architecture

## 1. Context

```mermaid
flowchart TB
  subgraph Site[Atlassian Cloud site]
    Jira[(Jira Software)]
    Rovo[Rovo chat]
    subgraph App[IncidentBridge Forge app]
      UI[Custom UI - React + Atlaskit<br/>jira:globalPage / jira:adminPage]
      RES[Resolvers]
      WT[Web trigger: /ingest]
      CON[Async consumers]
      SCH[Scheduled trigger: reconcile]
      ACT[Rovo actions - GET only]
      DOM[Domain + Application layer]
      KVS[(KVS)]
      CES[(Custom Entity Store)]
      Q[[Forge Queue]]
    end
  end
  SIM[Labelled event simulator<br/>scripts/simulate.ts] -- HMAC signed --> WT
  UI -- invoke --> RES --> DOM
  WT --> Q --> CON --> DOM
  SCH --> DOM
  Rovo --> ACT --> DOM
  DOM --> KVS & CES
  DOM -- requestJira --> Jira
  UI -- rovo.open --> Rovo
```

## 2. Layering

| Layer | Location | Depends on | Notes |
|---|---|---|---|
| Domain | `src/modules/*/domain`, `src/platform/{policy,workflow}` | nothing | Pure TS. Deterministic. Holds most of the unit tests |
| Application | `src/modules/*/application` | domain, ports | Use cases. Enforces authz, guards, audit and events |
| Ports | `src/shared/ports.ts` | — | Repository, JiraGateway, EventPublisher, Clock, IdGenerator, AuditLog |
| Adapters | `src/integrations/forge`, `src/integrations/memory` | `@forge/*` | Forge implementations and in-memory test doubles |
| Entry points | `src/resolvers`, `src/triggers`, `src/agents` | application | Thin. Zod-validate input, build `ActorContext` from Forge `context` |
| UI | `static/frontend` | `@forge/bridge`, Atlaskit | No business rules. Shows server decisions |

## 3. Request flow: a state-changing command

1. The UI calls `invoke('release.approve', {releaseId, expectedVersion})`.
2. The resolver parses the input with Zod and builds an `ActorContext` from `context.accountId` and `context.installContext`.
3. The use case:
   1. loads the aggregate by key (strongly consistent);
   2. resolves the actor's roles from configuration;
   3. checks the transition with the workflow engine;
   4. evaluates the policy;
   5. applies the change;
   6. persists it with `kvs.transact()` (version check + audit record + outbox event).
4. The event is pushed to the Queue. Consumers run side effects, such as creating Jira issues, idempotently.
5. The resolver returns a typed result: `{ok:true,data}` or `{ok:false,error:{code,message,reasons}}`.

The outbox and the aggregate are written in the same transaction (≤25 ops). A scheduled reconciler re-pushes outbox entries that were never acknowledged. See `event-architecture.md`.

## 4. Source of truth

| Data | Owner |
|---|---|
| Jira issue status, assignee, comments | **Jira**. The app stores only the issue key and its last synced snapshot |
| Releases, incidents, evidence, mitigations, approvals, recovery, policy, config, audit | **Forge storage** (per installation, so tenant isolation is provided by the platform) |

**Reconciliation:**
- A scheduled trigger and on-open refresh query Jira for linked issues (JQL by key list) and update the snapshots.
- When a linked issue has been deleted in Jira, the task is marked `ORPHANED`. The app never recreates it automatically.

## 5. Manifest modules (planned)

| Module | Key | Purpose |
|---|---|---|
| `jira:globalPage` | `incidentbridge-home` | Dashboard, release, incident and recovery workspaces |
| `jira:adminPage` | `incidentbridge-admin` | Administration |
| `function` + resolver | `resolver` | UI backend |
| `webtrigger` (urlFormat v2) | `ingest` | Signed deployment, alert, QA and mitigation results (simulator) |
| `consumer` | `domain-events` | Side effects |
| `scheduledTrigger` | `reconcile` | Jira sync, outbox redelivery, approval expiry |
| `rovo:agent` | `reliability-commander` | Advisory agent |
| `rovo:action` ×~8 | `get-*` | Read-only context actions |

Scopes (proposed minimum):
- `storage:app`
- `read:jira-work`
- `write:jira-work`
- `read:jira-user`

`manage:jira-configuration` is added only if the admin permission check needs it. Verify this in Phase 1.

## 6. Key constraints and how we handle them

| Constraint | Handling |
|---|---|
| 25s resolver timeout | Bounded computations. Long work goes to consumers (55s–900s) |
| CES queries are eventually consistent | Guards read by key only. Lists may lag by seconds, and the UI shows a "refreshing" state |
| At-least-once events | Dedup with `FAIL_IF_EXISTS` on `processed:{consumer}:{eventId}` |
| Unauthenticated web trigger | HMAC-SHA256, a ±5 min timestamp window, a nonce store with TTL |
| No server-side Rovo invocation | Rovo is optional. Every feature works without it |

## 7. Directory structure (adapted from the master spec)

The tree follows master spec §14. Changes:
- `src/integrations/{forge,memory}` split ports from adapters.
- `contracts/` holds TypeScript Zod modules plus generated JSON Schema rather than hand-written JSON.
- The `tests/e2e` suite runs against the Custom UI with a mocked bridge. Real-site checks are a manual checklist.

## 8. Upgrade 2026-12: enterprise reliability architecture

The upgrade keeps the modular monolith. It adds three bounded contexts (**recovery monitoring**, **organizational context**, **reporting**), a provider port for telemetry, a gateway for the Teamwork Graph, and five deterministic advisor views for the Rovo agent. No new manifest modules were added except four Rovo `action`s and their functions. The only new scopes are two read-only Teamwork Graph scopes.

```mermaid
flowchart LR
  subgraph Sources[Event sources]
    SIM[Signed simulator<br/>scripts/simulate.mts]
    DEMO[In-app demo scenarios A–G<br/>Simulated, admin + demo mode]
  end
  subgraph App[IncidentBridge Forge app]
    ING[Ingestion router<br/>Zod + HMAC + dedup]
    INC[Incident service<br/>workflow: DETECTED…VERIFYING→RESTORED→CLOSED]
    MIT[Mitigation service<br/>distinct approvers, SoD]
    ORC[Team Orchestrator<br/>real Jira issues]
    REC[Recovery monitoring service<br/>policy-driven, deterministic]
    PROV[[MonitoringProvider port]]
    SIMP[Simulated provider]
    CTX[Context service<br/>Incident Context Graph]
    TWG[[TeamworkGraphGateway]]
    REP[Reporting service<br/>Reliability Impact Dashboard]
    ADV[Advisor views<br/>facts / hypotheses / unknowns / authority]
    RUN[CommandRunner<br/>audit hash chain + outbox]
  end
  JIRA[(Jira)]
  TW[(Atlassian Teamwork Graph<br/>Preview, as the user)]
  ROVO[Rovo: Reliability Commander<br/>GET actions only]
  UI[Custom UI]

  SIM -- MonitoringAlert / DeploymentEvent / MetricSample --> ING
  DEMO --> ING
  ING --> INC & MIT & REC
  INC --> ORC --> JIRA
  REC --> PROV --> SIMP
  REC -- applyMonitor --> INC
  CTX --> INC & ORC & MIT
  CTX --> TWG --> TW
  REP --> INC & MIT & ORC
  ROVO --> ADV --> INC & CTX & MIT
  UI --> INC & MIT & REC & CTX & REP
  INC & MIT & REC --> RUN
```

| Component | Status | Notes |
|---|---|---|
| Recovery Verification Engine (`src/modules/recovery/domain/monitoring.ts`, `application/recovery-monitoring-service.ts`) | Implemented | Policy snapshot per round; order-independent; MONITORING_HEALTHY decided by the system; IC still confirms restoration |
| `MonitoringProvider` + simulated provider (`src/integrations/simulated/`) | **Simulated** | Active only in demo mode. External providers send signed `MetricSample`s (implemented). Pull integrations (Datadog, Prometheus…) are **Planned** |
| Incident Context Graph (`src/modules/context/`) | Implemented | Pure graph builder; every edge has a basis (CONFIGURED, OBSERVED, CORRELATED, CONFIRMED, DERIVED, SIMULATED, TEAMWORK_GRAPH) |
| Teamwork Graph gateway (`src/integrations/forge/teamwork-graph.ts`) | Implemented, **not verified on site** | `requestTeamworkGraph` as the user, 2 read scopes, 5-min per-user cache, honest EMPTY/UNAVAILABLE |
| Reporting (`src/modules/reporting/`) | Implemented | Recorded data only; Unknown ≠ 0; definitions and n per metric |
| Rovo advisor (`src/agents/advisor.ts`) | Implemented, new actions not yet run in Rovo chat | Read-only; authority from the live permission table |
| Demo run guard and reset (`src/platform/demo/`) | Implemented | Guarded `archiveSimulated` transition; nothing is deleted |

New entry points:
- resolvers `context.get`, `recovery.collectTelemetry`, `dashboard.get`, `demo.listScenarios`, `demo.reset`, `demo.getTelemetryProfiles` and `demo.setTelemetryProfile` (see `contracts/api/resolvers.md`);
- Rovo actions `explain-root-cause`, `generate-response-plan`, `explain-release-gate` and `summarize-postmortem`;
- the scheduled reconcile step `recovery` (sweeps monitors for timeouts and watch-window expiry).
