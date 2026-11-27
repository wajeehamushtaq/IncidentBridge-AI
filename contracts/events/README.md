# Domain Event Contracts

- The envelope, delivery semantics and catalogue are in `docs/architecture/event-architecture.md`.
- Each event type is implemented as a Zod schema in `contracts/events/<EventType>.v<N>.ts`, starting in Phase 1. It is registered in `contracts/events/registry.ts` as `{type, version, schema}`.
- JSON Schema files are generated into `contracts/events/json/` for documentation (`npm run contracts:generate`).

## Versioning rules
1. Adding an optional field does not need a version bump.
2. Removing or renaming a field, or changing its type or meaning, requires `schemaVersion + 1`. Consumers support N and N−1 during migration.
3. Never reuse a version number.
4. Contract tests in `tests/contract/events.test.ts` cover every registered schema with a valid fixture and at least one invalid fixture.
