# Spec E2: Recovery Verification Engine

This extends RecoveryGuard (`recovery-guard.md`). The engine decides `MONITORING_HEALTHY` from metric samples instead of a single health signal or a person's click.

## Business requirement
An incident is not resolved because a rollback was approved, or even executed. It is resolved when monitoring evidence shows the service has stayed healthy for a configured window, and the incident commander then confirms restoration.

## Lifecycle mapping
No new incident states. The requested lifecycle maps onto the existing machine:

| Requested | Implemented as |
|---|---|
| MITIGATING → MONITORING | A successful mitigation (or "no mitigation needed") → `VERIFYING`, with a recovery monitor |
| MONITORING → RESOLVED | Monitor RECOVERED → `MONITORING_HEALTHY` passes (system) → all checks ready → the **IC** confirms → `RESTORED` |
| RESOLVED → CLOSED | `close` (a published postmortem is required for P1/P2) |
| MONITORING → REOPENED | Monitor REGRESSED or RECOVERY_FAILED → `MONITORING_HEALTHY` fails → `VERIFYING → INVESTIGATING` |
| RESOLVED → REOPENED | A regression within `postRestoreWatchMinutes` after restoration → automatic `reopen` (actor `system`) |

## Recovery policy (configuration, `recoveryPolicies[]`)
| Field | Meaning |
|---|---|
| `serviceIds`, `isDefault` | Which services the policy covers. Services with no explicit policy use the single default policy. Services with no policy at all are listed as "not monitored" |
| `conditions[]` | `{metric, operator LT/LTE/GT/GTE, threshold, regressionThreshold?}` over `error_rate_5xx_pct`, `latency_p95_ms`, `latency_p99_ms`, `cpu_pct`, `memory_pct`, `queue_lag_seconds`, `availability_pct`, `synthetic_check_pass_pct` |
| `healthyWindowMinutes`, `minConsecutiveHealthy` | Both must be met by one unbroken run of healthy samples |
| `maxSampleGapMinutes` | A larger gap between samples breaks the run, because missing data is UNKNOWN |
| `regressionConsecutive` | The number of consecutive samples beyond a regression threshold that counts as a regression |
| `recoveryTimeoutMinutes` | Not recovered by `startedAt + timeout` → RECOVERY_FAILED |
| `postRestoreWatchMinutes` | The regression watch after restoration (0 = off) |

Validation rules:
- ids are unique;
- each service is covered at most once;
- there is at most one default policy;
- a policy names at least one service or is the default;
- a regression threshold must be worse than its healthy threshold;
- the timeout must be longer than the window.

## Decision rules (pure, `src/modules/recovery/domain/monitoring.ts`)
1. **Sample verdict:**
   - REGRESSION if any condition crosses its regression threshold;
   - otherwise UNHEALTHY if any condition misses its threshold;
   - otherwise UNKNOWN if any metric is missing;
   - otherwise HEALTHY.
2. **RECOVERED:** the first time a run of HEALTHY samples reaches `minConsecutiveHealthy` and spans `healthyWindowMinutes`, observed no later than the deadline.
3. **REGRESSED:** `regressionConsecutive` consecutive REGRESSION samples, at any time, including after RECOVERED.
4. **RECOVERY_FAILED:** not RECOVERED when the deadline has passed. This is evaluated on every sample and by the scheduled sweep.
5. **Final decisions:** REGRESSED and RECOVERY_FAILED end the round. RECOVERED is final except for a later regression.
6. **Determinism:**
   - While MONITORING, the decision depends only on the sorted set of samples.
   - Duplicates (same `sampleId`) are ignored, and arrival order does not matter.
   - Samples are ignored if they were observed before `notBefore` (mitigation completion), more than 2 minutes in the future, for an unmonitored service, or after the round ended.
7. **Policy snapshot:** each round keeps a copy of the policy and the configuration version. Changing the configuration mid-round does not move the goalposts.
8. **Aggregate across services:**
   - any REGRESSED → REGRESSED;
   - otherwise any RECOVERY_FAILED → RECOVERY_FAILED;
   - otherwise all RECOVERED → RECOVERED;
   - otherwise MONITORING.

## Sources of samples
| Source | Label | Status |
|---|---|---|
| Signed `MetricSample` ingestion event (HMAC web trigger) | Simulated (`source: SIMULATOR`) | Implemented |
| `HealthSignal` events become `synthetic_check_pass_pct` 100/0 samples under a policy | Simulated | Implemented |
| `MonitoringProvider` port: "Collect telemetry" button and the 5-minute scheduled sweep | `SimulatedMonitoringProvider` in demo mode | Implemented (**Simulated**) |
| Real providers (Datadog, Prometheus, CloudWatch adapters) | — | **Planned**. They need provider credentials as encrypted Forge variables |

The simulated provider is deterministic: its sample ids depend only on (service, anchor, minute), so repeated collections are idempotent. Demo admins choose one profile per service: RECOVERING (the default), REGRESSING or NOT_RECOVERING.

## Guards and security
- **No manual pass:** while a monitor exists, a person cannot pass `MONITORING_HEALTHY` (PRECONDITION_FAILED, audited as DENIED). Reporting FAILED is still allowed.
- **Restoration stays with the IC:** the engine never restores an incident. The IC still runs `confirmRestoration`, which re-checks readiness on the server. AI (Rovo) has read-only access to the monitor.
- **Who can collect:** `recovery.collectTelemetry` is open to responder roles. Telemetry profiles can be set only by ADMIN, and only in demo mode.
- **Recording:** every applied batch writes the incident (optimistic version), an audit record (`recovery.recordMetrics`, with sample counts and the explanation), and, when the decision changes, an evidence item (`kind METRIC`, `ref recovery-monitor`) plus versioned events:
  - `RecoveryMonitorEvaluated@1`,
  - `RecoveryEvidenceReceived@1`,
  - `RecoveryVerificationFailed@1`,
  - `IncidentReopened@1`.
- **Storage bounds:** at most 60 samples per service and 5 monitored services per incident, which keeps the aggregate under the 240 KiB KVS value limit.

## Tests
- Unit: `tests/unit/modules/recovery/monitoring.test.ts` (rules, determinism, timeout, watch window, simulator) and `tests/unit/modules/incident/recovery-monitor.test.ts` (aggregate effects).
- E2E: `tests/e2e/recovery-verification.test.ts` (flows 1 and 6 of the request, the bypass refusal, signed samples, duplicates and out-of-order delivery).
- UI: `static/frontend/tests/recovery-monitor.test.tsx` (including an axe accessibility check).
