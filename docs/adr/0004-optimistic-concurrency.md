# ADR-0004: Optimistic concurrency with version checks inside `kvs.transact()`
- **Status:** Accepted. Verified on site 2026-12-01: conditional entity transactions work, and stale updates fail with `CONDITIONAL_CHECK_FAILED`. Platform constraint: entity `integer` is 32-bit, so timestamps are ISO strings
- **Context:** Concurrent approvals and duplicate events must not corrupt state. A transaction supports at most 25 operations, with conditions.
- **Decision:**
  - Every aggregate has a `version`.
  - `save()` performs aggregate + audit + outbox (+ dedup/lock key) in one transaction, conditioned on the stored version.
  - On a mismatch it raises `CONFLICT`.
  - Fallback if entity attribute conditions are unsupported: a KVS `lock:{id}` key holding the version.
- **Consequences:** No lost updates. Callers must handle CONFLICT, which the UI does by reloading. A save is limited to 25 ops in total.
