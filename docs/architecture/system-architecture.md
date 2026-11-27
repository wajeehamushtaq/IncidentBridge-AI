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
