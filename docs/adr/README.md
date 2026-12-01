# Architecture Decision Records

| ADR | Title | Status |
|---|---|---|
| [0001](0001-modular-monolith.md) | Modular monolith with DDD bounded contexts | Accepted |
| [0002](0002-custom-ui-atlaskit.md) | Custom UI + Atlaskit | Accepted |
| [0003](0003-storage-ces-and-kvs.md) | CES for aggregates, KVS for config and idempotency | Accepted |
| [0004](0004-optimistic-concurrency.md) | Optimistic concurrency via `kvs.transact()` | Accepted (verified on site) |
| [0005](0005-at-least-once-events.md) | Outbox + idempotent consumers | Accepted |
| [0006](0006-hmac-webtrigger.md) | HMAC-signed web trigger | Accepted |
| [0007](0007-rovo-read-only-advisor.md) | Rovo as a read-only advisor | Accepted |
| [0008](0008-node24-runtime.md) | Node 24 runtime | Accepted |
| [0009](0009-synchronous-idempotent-ingestion.md) | Synchronous, idempotent ingestion in the web trigger | Accepted |

Template: Status / Context / Decision / Consequences. Never edit an accepted ADR. Write a new ADR that supersedes it.
