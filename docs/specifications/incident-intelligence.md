# Spec B — Incident Intelligence

## Business requirements
- BR-B1. Detect and triage critical incidents quickly, from signed alerts or manual declaration.
- BR-B2. Correlate incidents with deployments **without assuming causation**.
- BR-B3. Rank evidence so responders read the most relevant first.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-B1 | Declare an incident manually (title, services, severity, description) |
| FR-B2 | Ingest signed `MonitoringAlert` events through the web trigger (see "Ingestion Contract" in `contracts/api/resolvers.md`) |
| FR-B3 | Map severity using configured rules (service tier × alert type × threshold), with manual override and a recorded reason |
| FR-B4 | Deduplicate with `dedupKey = hash(source, fingerprint ?? alertId, primaryService)` within a configurable window (default 60 min). Duplicates merge into the open incident |
| FR-B5 | Identify affected services: alert service + registry dependents (impact) |
| FR-B6 | Correlate deployments (rules in `../workflows/incident.md`) |
| FR-B7 | Retrieve historical incidents with the same service or tags (via IncidentMemory) |
| FR-B8 | Rank evidence: `rank = recency × relevance × sourceReliability` (deterministic; weights in config) |
| FR-B9 | List suspected causes as HYPOTHESIS with confidence and with supporting and contradicting evidence. Classify INSUFFICIENT_EVIDENCE when appropriate |
| FR-B10 | Assess business impact: service tier, customer-facing flag, and affected-user estimate if supplied. Unknown is shown as unknown |
| FR-B11 | (Stretch) Detect from Jira events: an issue created with a configured label or type |

## Evidence ranking v1
- `recency`: 1.0 if within 15 min of the incident start, decaying linearly to 0.2 at 6h.
- `relevance`: 1.0 for the same service, 0.6 for a dependency, 0.3 for unrelated.
- `sourceReliability`: SIMULATOR monitoring 0.9, QA 0.9, USER note 0.6, JIRA 0.7. All are configurable.
- Ties are broken by `observedAt` desc, then `id`, which keeps the order deterministic.

## Implementation decisions (Phase 3)

These details were settled during implementation. Tests cover each one.

**Hypothesis scoring (deterministic):**
- Deployment confidence scores: HIGH = 3, MEDIUM = 2, LOW = 1.
- Infrastructure: 2 per INFRA_EVENT evidence item, plus 1 for an `infra` alert signal.
- Third party: 2 per VENDOR_STATUS item.
- Each evidence *stance* (supports or contradicts) adds or subtracts 1 for every cause of that type.

**Classification rules:**
- A human-CONFIRMED cause decides the classification.
- Otherwise, the best type with a score above 0 wins.
- When two types share the top score, the result is INSUFFICIENT_EVIDENCE (contradictory evidence).
- With no positive hypothesis, the result is INSUFFICIENT_EVIDENCE, or UNKNOWN when non-alert evidence exists but matches no pattern.
- REJECTED causes are excluded.

**Human decisions:** they survive re-correlation, because causes have stable ids (`deployment:{id}`, `infrastructure`, `third-party`).

**Who may confirm or reject a cause:** the incident commander, or an owner (in the service registry) of an observed service.

**Ingestion and dedup:**
- Delivery dedup uses `ingest:{source}:{id}`.
- Re-firings of the same alert are merged through the pointer `dedup:incident:{dedupKey}`, which lives for the dedup window. The alert count and alert list grow, but evidence is added only once.
- When concurrent first alerts arrive, one claims the pointer and the others back off and merge. A pointer abandoned by a crashed creator is taken over.
- A closed incident is never re-opened by an alert: a new incident is created instead.

**Out-of-order events:** a COMPLETED deployment re-correlates open incidents on that service and its dependents. Up to 10 incidents are updated, and the fresh deployment is passed in directly because index queries are eventually consistent.

**Unapproved deployments:** a deployment whose release was not APPROVED when it started, or is not registered, is flagged `unapproved` (governance signal). It does not move the release's state.

**Severity:** taken from `severityRules` in the configuration (first match wins), otherwise `defaultSeverity`.

**Evidence ranking constants:**
- recency: 1.0 within 15 minutes, falling linearly to 0.2 at 6 hours;
- relevance: 1.0 for the same service, 0.6 for an affected service or dependency, 0.3 otherwise;
- reliability: SIMULATOR 0.9, JIRA 0.7, USER 0.6, and 0.9 for QA results.

These constants are code, not configuration, in the MVP.

## Acceptance criteria
See `../workflows/incident.md` for the dedup, correlation and infrastructure scenarios. In addition:
- **Given** two pieces of evidence pointing to different causes with equal weight, **When** classified, **Then** the classification is INSUFFICIENT_EVIDENCE and both hypotheses are listed with their contradicting evidence.
- **Given** an alert whose signature is invalid, **Then** the response is 401, no incident is created, and a security audit record with actor `simulator` and outcome DENIED is written.
- **Given** an alert for an unregistered service, **Then** the incident is created with service "unknown:{name}" and flagged for admin review. The alert is not dropped.

## Security
- Web trigger: HMAC-SHA256 over `timestamp + "." + rawBody`, with the secret in an encrypted Forge variable, a ±300s window, and a nonce claim. A constant-time compare is required.
- Evidence fields are capped and sanitized. Log excerpts are redacted for common secret patterns (tokens, emails, IPs are configurable) before storage.
- Incident reads require that the user is a configured responder or a Jira user with access to the configured project.

## Contracts
- `incident.declare`
- `incident.get`
- `incident.list`
- `incident.triage`
- `incident.addEvidence`
- `incident.confirmCause`
- `incident.rejectCause`
- `incident.reopen`
- `incident.close`

Ingestion types: `MonitoringAlert`, `DeploymentEvent`, `QaResult`, `MitigationResult`, `HealthSignal`.

## Test scenarios
- Unit:
  - dedup key and window edges
  - correlation (each confidence rule, no deployment, deployment of an unrelated service)
  - ranking determinism
  - classification, including the contradiction case
  - severity mapping
- Contract: valid and invalid payloads for each ingestion type.
- Security: bad signature, expired timestamp, replayed nonce, oversized body.
- Reliability: the same alert ×3 concurrently, and out-of-order deploy/alert events.
- E2E: Scenarios 2, 3, 4 and 6.

## Definition of Done
Common DoD, plus Scenarios 3 and 6 demonstrated.
