# Platform Verification Log

These are facts that were checked against official Atlassian documentation on **2026-11-26**. Re-check them before you depend on one, and record any change here.

| # | Fact | Design impact | Source |
|---|------|---------------|--------|
| P1 | Runtimes `nodejs24.x`, `nodejs22.x`, `nodejs20.x`. The legacy runtime is deprecated | Use `nodejs24.x` | developer.atlassian.com/platform/forge/runtime-reference/ |
| P2 | Memory is 512MB by default and up to 1,024MB (`runtime.memoryMB`) | Default is fine | /platform/forge/limits-invocation/ |
| P3 | Timeouts: UI resolvers 25s; web triggers and Rovo actions 55s; async consumers 55s by default, up to 900s (`timeoutSeconds`) | Keep resolvers bounded. Move heavy work to consumers | /platform/forge/limits-invocation/ |
| P4 | Payloads: 5MB per invocation. A frontend request is limited to 500KB | Paginate lists | /platform/forge/limits-invocation/ |
| P5 | Rate limits: 1,200 invocations per user per minute; 7,000 per install per minute (300 per second) | No polling loops | /platform/forge/limits-invocation/ |
| P6 | Async events (`@forge/events` `Queue`, `consumer` module) are delivered **at least once** with 24h retention. A push carries up to 50 events or 200KB. Delays are up to 15 min. The limit is 500 events per minute. Retries use `InvocationError` (`retryAfter` ≤900s, `retryData` ≤4KB). A chain may contain at most 1,000 pushes | Idempotent consumers, dedup store, failed-event store | /platform/forge/runtime-reference/async-events-api/ ; /platform/forge/limits-async-events/ |
| P7 | KVS and the Custom Entity Store are exposed through `@forge/kvs` and require the `storage:app` scope. Keys are up to 500 chars and values up to 240KiB. Per install: 4,000 reads and 4,000 writes per minute | Keep aggregates small. Store evidence by reference | /platform/forge/limits-kvs-ce/ |
| P8 | CES allows 20 entities per app, 7 indexes and 50 attributes per entity, and attribute names up to 30 chars. Queries are **eventually consistent**; `get` is strongly consistent | Workflow decisions read by key. Only list views use queries | /platform/forge/limits-kvs-ce/ ; storage-api-custom-entities |
| P9 | `keyPolicy: 'FAIL_IF_EXISTS'` makes a conditional create. `kvs.transact()` is all-or-nothing, holds ≤25 ops (each key at most once) and supports `.check` conditions | Idempotency keys, nonces, and optimistic concurrency on `version` | storage-api-custom-entities ; /platform/forge/storage-reference/kvs-transactions/ (**detail page not yet read. Verify in Phase 1**) |
| P10 | Web trigger URLs are **not authenticated by the platform**. `urlFormat: v2` is recommended. The request object exposes `body`, `headers`, `method`, `path` and `queryParameters` | HMAC-SHA256, a timestamp window and a nonce replay store | /platform/forge/manifest-reference/modules/web-trigger/ |
| P11 | `rovo:agent` takes `key`, `name` (≤30 chars), `description`, `icon`, `prompt` (inline or a file path), `conversationStarters`, `actions` and `followUpPrompt`. An agent sees only data from the workspace it is installed in | Agent name: "Reliability Commander" (≤30 chars) | /platform/forge/manifest-reference/modules/rovo-agent/ |
| P12 | `rovo:action` takes `key`, `name`, `function`, `actionVerb` (GET/CREATE/UPDATE/DELETE/TRIGGER), `description` and typed `inputs`. The `context` carries `accountId` and `cloudId`. The docs say: "never rely on values passed as inputs to perform critical checks like authorization". Agents started from Automation will not call non-GET actions | MVP actions are GET-only. Authz uses `context.accountId` | /platform/forge/manifest-reference/modules/rovo-action/ |
| P13 | Rovo must be **activated** on the site. A frontend can open an agent with `rovo.open({type:'forge', agentKey, agentName, prompt})` and check `rovo.isEnabled()`. I found no server-side way to invoke an agent | The core app is deterministic. Rovo is advisory. The UI hides the "Ask Commander" button when Rovo is disabled | /platform/forge/apis-reference/ui-api-bridge/rovo/ ; /platform/forge/build-a-hello-world-rovo-agent/ |
| P14 | Forge CLI 16.0.0 requires Node ^22.23.4, ^24.22.1 or ≥26.12.1 | Use Node 24 locally | local `forge --version` |
| P15 | **Teamwork Graph API (Preview, checked 2026-12-07)**: `api.asUser().requestTeamworkGraph(query, variables)` in `@forge/api` (≥6.3.0; we have 8.5.1) POSTs GraphQL to `/graphql/twg`. It runs **as the user only**; apps cannot query as the app. No allowlist is mentioned: "Preview features are available to all users" | The context graph adapter calls it as the user and reports EMPTY or UNAVAILABLE honestly | /platform/forge/call-the-teamwork-graph-api/ ; /platform/teamwork-graph/scopes/ |
| P16 | Teamwork Graph scopes are read-only, one per object type (e.g. `read:graph:pull-request:external`, `read:graph:deployment:external`). **A missing scope returns empty results, not an error.** Apps with these scopes need an **org admin** to install. `forge lint` accepts both scopes (2026-12-07) and flags a major version upgrade | Request only these two. Empty is UNKNOWN. Judges must be org admins of their site | /platform/teamwork-graph/scopes/ ; /platform/teamwork-graph/limitations-and-considerations/ |
| P17 | Curated queries `jiraWorkItemLinkedExternalPullRequests` / `jiraWorkItemLinkedExternalDeployments` take `id: ID!` (a Jira issue ARI `ari:cloud:jira:{cloudId}:issue/{issueId}`) and page with `first` ≤ 25 / `after`. **The docs do not publish full query text or node fields.** The field names `ExternalPullRequest{id title url}` and `ExternalDeployment{id displayName url}` come from the object-type pages and are **unverified** until run on the site. Data exists only when a development-tool connector ingested it | The adapter requests a minimal field set and parses defensively. Status: implemented, **not verified on the site** | /platform/teamwork-graph/curated-queries/ ; object-types/ExternalPullRequest/ |
| P18 | `rovo:skill` (Preview, a directory with `SKILL.md`) and `rovo:mcp` (Preview, at most one per app, ≤50 tools) exist. From **2027-01-05** both require `app.rovo` metadata (`tag` ≤8, `description` ≤100, keywords ≤50 chars). `rovo:agentConnector` brings in externally hosted A2A agents (not used). There is **no supported REST API for reading the Jira development panel** (`/rest/dev-status` is internal) | Rovo: keep `rovo:agent` + GET `action` modules. Development data comes from Teamwork Graph (P15–P17) or the simulated pipeline | /platform/forge/manifest-reference/modules/rovo-skill/ ; rovo-mcp/ ; /cloud/jira/software/rest/api-group-development-information/ |

## Codegeist 2026 Official Rules (VERIFIED from the PDF of codegeist2026.devpost.com/rules the user supplied, captured 2026-11-25)

**Dates**
- Submission period: Oct 27, 2026 (9:00am PT) to **Dec 22, 2026 (12:00pm PT)**.
- Judging: Jan 5 to Feb 3, 2027.
- Winners announced around Feb 15, 2027.

**Project requirements**
- A Forge app that integrates with at least one of: Jira, Confluence, JSM, Bitbucket, Teamwork Graph, Rovo.
- It must be new, or rebuilt after Oct 27, 2026, with a Forge manifest.
- It must be **installable in a judge's test environment via an installation link**, run consistently, and **function as shown in the video and text**.

**Our category:** "Apps for Software Teams". The rules describe it as "deployment awareness, issue triage that actually understands what matters".

**Bonus "Best Agents – Rovo/Assignable agents"**
- Eligible: "a Forge app including the rovo:agent module, the rovo:agentConnector module, or apps with reusable rovo:skill and rovo:action modules that other agents can invoke as tools".
- Our `rovo:agent` and `rovo:action` modules qualify.
- A submission can win **at most one Grand Prize + one Bonus Prize**.
- Other bonuses: MCP (`rovo:mcp`), Teamwork Graph, Marketplace. They are not targeted.

**Submission requirements**
- A video **under 5 minutes, public on YouTube**, showing the app working, with no unlicensed third-party trademarks or music.
- An installation link, created by sharing the app as described at developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app.
- **Detailed configuration instructions** for judges.
- A text description, an explanation of how the project meets the technology requirement, the selected category and bonus, and a bonus write-up.
- A public source repo is **not** required.

**Judging**
- Stage 1 is pass/fail: fit with the theme and correct use of the required APIs.
- Stage 2 has five **equally weighted** criteria:
  1. **Technological Implementation**: "genuine, working, non-trivial … not … a single hardcoded demo path". This supports our config-driven design: judges must be able to run scenarios with their own data, not just our seed.
  2. **Design**: a complete, coherent product experience.
  3. **Potential Impact**: a credible, specific problem and audience.
  4. **Innovation/Idea**.
  5. **Presentation**: the video shows the app working end to end.

  Ties are broken in that order, so Technological Implementation matters most.

## Site and distribution notes (2026-11-27)

- `forge site provision` ("provision a demo site for development and testing") and `forge install --demo-site` exist in local Forge CLI 16.0.0 (verified with `forge --help`).
  - A community forum post (Oct 29, 2026, not staff) quotes the docs: demo sites include "enterprise editions of Jira, Confluence, Jira Service Management, and Rovo". They last 90 days, one per developer.
  - The official page (developer.atlassian.com/platform/forge/provision-a-demo-development-site/) could not be fetched by automation.
- **Risk:** free developer sites reportedly show Rovo "enabled" but no Chat (forum thread 103526, Oct 2026, no staff answer).
- **Installation link:**
  - Steps: developer console → app → Distribution → enable sharing → installation link.
  - Community sources say it requires a **production** deployment. This needs the user's explicit approval (CLAUDE.md rule) and is planned for Phase 8.
- **Judges' sites may not have Rovo.** The judge instructions must say Rovo is needed only for the agent, and all core features work without it.

## Verified from installed package types (2026-11-27)

These packages were installed: `@forge/kvs` 2.1.x, `@forge/events` 3.0.x, `@forge/resolver` 2.0.x, `@forge/api` 8.5.x and `@forge/bridge` 7.4.x.

- `kvs.transact()` returns a builder: `.set(key, value, {entityName, conditions?}, options?)`, `.delete(key, {entityName, conditions?})`, `.check(key, {entityName, conditions})`, then `.execute()`.
  - **Conditions exist only for Custom Entity Store records** (the `EntityConditions` type requires `entityName`).
  - Conditions are `Filter` builders: `new Filter().and('version', FilterConditions.equalTo(n) | notExists())`.
  - Consequence for ADR-0004: every versioned aggregate must be a CES entity with a top-level `version` attribute. Plain KVS keys can be part of a transaction but cannot be conditioned.
- `kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value, unit: 'SECONDS' } })` is supported.
  - **The error code returned when a key already exists is not documented in the package.** The adapter confirms an existing key by reading it back, and the self-test records the raw code.
- `ForgeKvsAPIError` exposes `code` and `responseDetails.status`.
- `@forge/events`:
  - `new Queue({ key }).push(events)`, where each event is `{ body, delayInSeconds?, concurrency? }`.
  - The consumer receives an `AsyncEvent` with `body`, `eventId` and `retryContext.retryCount`.
  - Retries work by returning `new InvocationError({ retryAfter, retryReason: InvocationErrorCode.*, retryData })`.
- `@forge/bridge`:
  - `rovo.isEnabled()`, and `rovo.open({ type: 'forge', agentKey, agentName, prompt? })`, which also accepts `'atlassian'` and `'default'` types.
  - `invoke()` resolves to either the body or `{ body, metadata }`. Without metadata, the body comes back directly.
- `forge lint` requires a **registered app ID** in the manifest. Validating the manifest is therefore blocked until `forge register`.

## Verified on the site (one-atlas-uydc, 2026-12-01, through the admin storage self-test)

| # | Fact | Consequence |
|---|---|---|
| S1 | `kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' })` on an existing key rejects with `ForgeKvsAPIError code=KEY_CONFLICT status=409` | Idempotency claims, nonces and dedup keys work as designed |
| S2 | **The custom-entity `integer` type is 32-bit.** Writing `Date.now()` (~1.7e12) fails with `INCORRECT_PROPERTY_TYPE status=400`; inside a transaction it surfaces as `UNPROCESSABLE_ENTITY status=422` | Timestamps are stored as ISO-8601 **strings**, which sort chronologically. The in-memory store enforces the same rule |
| S3 | A failed transaction condition returns `CONDITIONAL_CHECK_FAILED status=400` ("conditional check … or optimistic locking") | `classifyKvsError` must map this code to CONFLICT. Done in this fix |
| S4 | **Deployed custom entities cannot be retyped or removed.** Deploy fails with `ENTITY_VALIDATION_ERROR` ("Failed to validate custom entities") and gives no field detail | Entities were renamed (configuration, auditlog, releases, diagnostics). The originals stay declared as unused legacy entities. **Design entity schemas carefully before the first production deploy** |
| S5 | Plain-key-only transactions work | Confirmed |
| S6 | **Empty-string custom-entity attribute values are rejected** (`UNPROCESSABLE_ENTITY`, found when a deployment had no `completedAt` yet) | Optional attributes are omitted instead of set to `''`. The in-memory store enforces this |
| S7 | Web trigger URLs (`*.webtrigger.atlassian.app`) are reachable from the developer's network, unlike developer.atlassian.com. Without the secret the trigger answers 503 (fail closed) | The simulator can run locally or from the `simulate.yml` workflow |
| S8 | `forge variables set --encrypt --read-secret-value` (secret read from stdin) works from CI. The value takes effect on the next deploy | The deploy workflow sets `INGEST_HMAC_SECRET` before `forge deploy` |

## Still to verify (Phase 1)

- [x] **On the site:** 9/9 storage self-test checks pass (2026-12-01, after the S2/S4 fixes).
- [x] Rovo activation: `rovo.isEnabled()` returns true on the demo site (2026-12-01). The Rovo bonus is feasible.
- [x] Manifest validation: `forge lint -e development` gave "No issues found" in CI (run 46591581707, 2026-12-01). Custom-entity `type: any` attributes and the index syntax (plain string, or `name`/`partition`/`range`) are accepted. Deploy validated the manifest and installed with the scopes `read:jira-work`, `read:jira-user`, `storage:app`.
- [ ] The Jira `mypermissions` endpoint scope (`read:jira-user` vs `read:jira-work`).

- [ ] KVS transaction API detail page (P9): the exact `.check` condition syntax for entities.
- [ ] `@forge/resolver` and `@forge/bridge` versions in the current template.
- [ ] Jira notification API (`POST /rest/api/3/issue/{key}/notify`): its scope and behaviour from a Forge app.
- [ ] Scheduled trigger module limits, for reconciliation.
- [ ] Rovo activation on the developer site.
- [ ] Distribution: how to produce the judge installation link (`forge` distribution page in the developer console).
