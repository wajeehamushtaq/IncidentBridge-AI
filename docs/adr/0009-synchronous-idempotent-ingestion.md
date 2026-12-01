# ADR-0009: Process ingestion synchronously in the web trigger, idempotently
- **Status:** Accepted (Phase 3). Refines ADR-0005 and docs/architecture/event-architecture.md §2 (Ingestion).
- **Context:** The original design was verify → 202 → push an `IngestionReceived` event to the queue → process in a consumer. Each event is small, processing takes well under the 55 s web-trigger limit, and senders (monitoring, CI) retry on non-2xx responses. Synchronous processing lets the sender learn the result (incident id, duplicate, merged), which the simulator and demos rely on.
- **Decision:**
  1. Verify the HMAC, then claim the nonce (replay protection).
  2. Validate the payload against the Zod contract.
  3. Claim a delivery key `ingest:{source}:{id}` with FAIL_IF_EXISTS, which deduplicates at-least-once senders.
  4. Process the event in the same invocation and return 202 (accepted) or 200 (duplicate or ignored).
  5. On failure, release the delivery claim and return 500 so the sender retries.

  Domain events are still written to the outbox and pushed to the queue for downstream consumers.
- **Consequences:**
  - Simpler, and the result is visible to the sender.
  - Concurrency is handled by the dedup pointer claim, the version-checked commit, bounded retries with backoff, and takeover of a stale claim.
  - Very large bursts are limited by platform rate limits rather than buffered. That is acceptable for the MVP and noted in the limitations.
