# Security Architecture and Threat Model

## 1. Trust boundaries

```mermaid
flowchart LR
  subgraph Untrusted
    B[Browser / Custom UI iframe]
    S[Simulator / external sender]
    E[Evidence text, logs, Jira text]
    R[Rovo LLM output]
  end
  subgraph Trusted[Forge function runtime]
    V[Zod validation + authz]
    D[Domain + policy]
    ST[(Forge storage - per install)]
  end
  B -- invoke(payload) + platform context --> V
  S -- HMAC-signed HTTP --> V
  R -- action call + platform context --> V
  E -. stored as data .-> ST
  V --> D --> ST
```

**What we trust:** the Forge invocation `context` (`accountId`, `installContext`, `cloudId`) and our storage.

**What we never trust:** UI payloads, simulator payloads before the signature check, Rovo action inputs, and any free text.

## 2. STRIDE

| Threat | Example | Control | Test |
|---|---|---|---|
| **S**poofing | A forged actor ID in the payload. A forged webhook | `accountId` only from `context`. HMAC-SHA256 with constant-time compare | security/actor-spoof, security/hmac |
| **T**ampering | Stale writes. Editing audit records. A `force:true` flag | Optimistic version check. No audit update API plus hash chain. Zod `.strict()` | reliability/concurrency, audit/chain |
| **R**epudiation | "I didn't approve that" | Audit records hold accountId, time, policy version and evidence hash | audit/coverage |
| **I**nformation disclosure | A user reads an incident they shouldn't. Secrets in logs. The agent leaks restricted data | Object-level authz in every resolver and action. Redaction. Safe logger (allow-listed fields) | security/idor, logging/redaction |
| **D**enial of service | Alert flood. Oversized bodies | Dedup. Body size cap (64KB). Bounded loops. The platform rate limits | security/oversize, reliability/dup-flood |
| **E**levation of privilege | A non-IC confirms restoration. A self-approval. Activating a policy through AI | Permission matrix with default deny. SoD predicates. Rovo actions are GET-only | security/escalation, sod |

## 3. Specific controls

- **Scopes:** least privilege. Document a justification for each scope in `docs/security/scopes.md` (Phase 1).
- **Webhook ingestion:**
  - Headers `X-IB-Timestamp`, `X-IB-Nonce` and `X-IB-Signature: sha256=<hex>`.
  - Signature = `HMAC(secret, timestamp + "." + nonce + "." + rawBody)`.
  - The timestamp must be within ±300s, and the nonce is claimed with `FAIL_IF_EXISTS` and a 24h TTL.
  - The body is limited to 64KB.
  - Failures return a generic 401 and write an audit record.
- **Secrets:** only in Forge encrypted variables or the local `.env` (git-ignored). A secret scan runs in CI (gitleaks). Fixtures hold placeholder values only.
- **Output sanitization:** all user and evidence text is rendered as React text nodes, never `dangerouslySetInnerHTML`. Jira descriptions are built as ADF from text nodes.
- **Redaction:** evidence is scrubbed of token-like strings (`/(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/i`, JWT and bearer patterns) before storage.
- **Safe logging:** `log.info(event, {allowListedFields})`. Payloads are never logged whole.
- **Prompt-injection resistance:**
  - The agent has no write tools.
  - Untrusted text is wrapped and labelled.
  - The prompt tells the agent to treat it as data.
  - The eval set includes injection cases.
- **Tenant isolation:** Forge storage is per installation. We never store or accept a `cloudId` from payloads as a key.
- **Demo reset:** guarded by `demoMode`, `demo:marker`, the ADMIN role and an audit record.
- **Data retention:** documented. TTLs on nonces and markers. No PII beyond accountIds.

## 4. Residual risks and limitations
- The audit log is tamper-evident only at the application level. Someone with Forge developer access to the storage could alter data.
- The HMAC secret is a single shared secret per install. Rotation is manual in the MVP.
- Rovo LLM behaviour is non-deterministic. The controls limit its impact (read-only) but cannot guarantee its output.
- A judge installation uses the developer's distribution. Data stays on the judge's site.

## 5. Phase 7 security review (2026-12-03)
Scope: all 53 Custom UI resolvers, the 8 Rovo actions, the ingestion web trigger, frontend rendering and logging.

| # | Finding | Severity | Status |
|---|---|---|---|
| SR-1 | 12 commands (release evidence/assessment/approve/reject/cancel, mitigation approve/reject/cancel/start/record, proposal activate/reject) loaded the target **before** the role check. A signed-in user without a role could tell existing ids from unknown ones (NOT_FOUND vs FORBIDDEN). | Low (ids are random UUIDs; no data returned) | **Fixed**: `assertMayAttempt` (role-only) runs before loading. The full check (SoD, ownership) still runs after loading. The denied attempt is audited. Regression test: `tests/security/resolver-authz.test.ts` |
| SR-2 | The AI eval dataset was not valid YAML (unquoted `: `) | Low (tooling) | **Fixed**, with a contract test |

Checked with no finding:
- Every resolver refuses unauthenticated callers. Every resolver except `me.get` refuses role-less callers (automated sweep).
- Strict schemas reject an actor id in a payload. Identity comes only from the invocation context, for resolvers and for Rovo actions.
- No `dangerouslySetInnerHTML` or `eval`. External links accept only https and open with `rel="noreferrer noopener"`. Jira links use the platform `siteUrl`.
- Internal errors map to a generic `INTERNAL` message. Logs use an allow-list of keys (no payloads, text or secrets).
- Display names are fetched as the signed-in user, so Jira profile-visibility rules apply. They are display-only; authorization never uses names.
- The "Ask Reliability Commander" prompt contains only ids, never user-entered text.

## 6. Upgrade 2026-12: new surface and controls

| Threat | Control | Test |
|---|---|---|
| Forged telemetry declares recovery | `MetricSample` is HMAC-signed like every ingestion event. Samples before mitigation completion, more than 2 min in the future, outside the watch window, or for unmonitored services are ignored. The decision needs a full healthy window **and** the IC's confirmation | `tests/e2e/recovery-verification.test.ts`, `tests/unit/modules/recovery/monitoring.test.ts` |
| Manual override of policy-driven monitoring | A manual PASS of MONITORING_HEALTHY under a policy is refused and audited | E2E 1 |
| Duplicate or reordered sample delivery changes the outcome | Dedup by sample id. Evaluation is order-independent | recovery E2E |
| Teamwork Graph leaks data a user cannot see | Called **as the user** (`asUser().requestTeamworkGraph`). The cache key includes the accountId. Only 2 read-only scopes. Titles are sanitized; only https URLs are rendered | `tests/unit/modules/context/graph.test.ts`, `tests/contract/manifest.test.ts` (no write or broad graph scopes) |
| Context graph presents correlation as causation | Edges carry a basis. A cause is CONFIRMED only after a human decision; rejected hypotheses get no edge | `tests/integration/context-graph.test.ts` |
| AI bypasses approval (prompt injection, smuggled `accountId`/`approve` inputs, urgency) | Actions are GET-only. `AgentServices` exposes read methods only. Identity comes from the context. Undeclared inputs are stripped. Free text is `untrusted_text`. Authority is read from the permission table | `tests/e2e/ai-governance.test.ts` (every action × every role leaves entities, audit and outbox unchanged) |
| Demo reset abused to close real incidents or erase history | ADMIN, demo mode, and a `demo:incident:{id}` marker written only by `DemoService.runScenario`. Each archive is audited. Nothing is deleted | `tests/security/separation-of-duties.test.ts`, `tests/e2e/demo-scenarios.test.ts` |
| One person pushes a mitigation through alone | `notCreator` predicate; each required role needs a different approver | `tests/security/separation-of-duties.test.ts`, E2E 4 |
| Dashboard misleads (fabricated improvement, Unknown shown as 0) | Recorded data only; `null` = Unknown; `n` and the definition are returned; simulated data is labelled | `tests/unit/modules/reporting/metrics.test.ts` |

**Residual risks:**
- The Teamwork Graph node field names are unverified (Preview API).
- The simulated provider is not a real monitoring integration.
- The agent's prose quality is still measured manually (AI eval E17–E21 pending).
