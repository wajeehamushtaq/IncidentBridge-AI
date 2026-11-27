# ADR-0003: Custom Entity Store for aggregates, KVS for config, idempotency and outbox
- **Status:** Accepted (verify the API details in Phase 1)
- **Context:** List screens need queries by status, service and time. Guards need strong consistency. Idempotency needs conditional creates. Limits: 240KiB values, 20 entities with 7 indexes each (P7–P9).
- **Decision:** See `docs/architecture/data-model.md`. Guards read by key only. CES queries serve list views only.
- **Consequences:** List views may lag briefly because CES queries are eventually consistent. Aggregates must stay small, with evidence capped and archived.
