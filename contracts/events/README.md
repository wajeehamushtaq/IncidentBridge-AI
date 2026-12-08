# Domain Event Contracts

- The envelope, delivery semantics and catalogue are in `docs/architecture/event-architecture.md`.
- Each event type is implemented as a Zod schema in `contracts/events/<EventType>.v<N>.ts`, starting in Phase 1. It is registered in `contracts/events/registry.ts` as `{type, version, schema}`.
- JSON Schema files are generated into `contracts/events/json/` for documentation (`npm run contracts:generate`).

## Events added in the upgrade (2026-12)
| Event | Payload | Emitted when |
|---|---|---|
| `RecoveryMonitorEvaluated@1` | incident ref, `round`, `status` (MONITORING/RECOVERED/REGRESSED/RECOVERY_FAILED), `effect` (NONE/CHECK_PASSED/CHECK_FAILED/REOPENED), `services[] {serviceId, status}`, `simulated` | The recovery monitor decision changes (not on every sample) |

The archive transition `archiveSimulated` reuses `IncidentClosed@1`, with reason `Demo reset: simulated scenario incident archived (not restored).`

The schemas live in `src/platform/events/registry.ts`. That is where the Forge bundler includes them, and it replaces the `contracts/events/*.ts` paths planned in Phase 0.

## Versioning rules
1. Adding an optional field does not need a version bump.
2. Removing or renaming a field, or changing its type or meaning, requires `schemaVersion + 1`. Consumers support N and N−1 during migration.
3. Never reuse a version number.
4. Contract tests in `tests/contract/events.test.ts` cover every registered schema with a valid fixture and at least one invalid fixture.
