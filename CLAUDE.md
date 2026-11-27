# CLAUDE.md — IncidentBridge AI

Working guide for AI assistants and humans contributing to this repository. Read this file and the relevant spec in `docs/specifications/` before changing code.

## Governing principle

**AI recommends. Policies govern. Humans authorize. Software executes.**

- AI (Rovo) never approves releases or mitigations, never changes active policies, and never skips workflow guards.
- The frontend is untrusted. The server checks every transition, role, actor and object.

## Project

- Atlassian Forge app (Jira Software) for Codegeist 2026, category "Apps for Software Teams". It also targets the Rovo bonus, which still needs to be checked against the official rules.
- The submission deadline is **Dec 22, 2026, 12:00pm PT**. This is verified from the official rules.
- Judges reject "a single hardcoded demo path". Every flow must work with data entered through the UI and configuration, not only the seed.
- Setup guide for new contributors: `docs/setup/getting-started.md`.
- Progress tracker: `docs/PROJECT_STATUS.md`. Backlog: `docs/backlog.md`.
- Platform facts and their sources: `docs/architecture/platform-verification.md`. Check there before you rely on any Forge or Rovo capability.

## Environment

- The Forge CLI 16.x **rejects Node v26.5.0** (the machine default). Use Node 24 LTS (`nvm use 24`), or v26.13.1 or later.
- The app runtime is `nodejs24.x`.
- Package manager: npm (decided in Phase 1; it matches the Forge templates).
- Never deploy to the `production` Forge environment, and never run destructive operations, without the user's explicit approval. Use `development` only.

## Architecture map

The architecture is a modular monolith. The domain layer is pure TypeScript and has no Forge imports.

```
src/modules/<context>/domain        entities, value objects, domain services (pure)
src/modules/<context>/application   use cases (commands/queries), depend on ports
src/platform/{policy,workflow,configuration,authorization,events}
src/integrations/forge/*            adapters: KVS/CES repositories, Jira gateway, Queue
src/integrations/memory/*           in-memory adapters for tests
src/resolvers/                      Custom UI resolver entry points (thin)
src/triggers/                       web triggers, async consumers, scheduled triggers
src/agents/                         Rovo action handlers (read-only in MVP)
src/contracts/                      Zod schemas for resolver I/O and ingestion (docs in contracts/)
src/platform/events/registry.ts     versioned domain event schemas
static/frontend/                    React Custom UI + Atlaskit
```

Bounded contexts: release, risk, incident, orchestration, mitigation, recovery, audit, learning, plus platform services.

## Rules

1. Implement one approved phase at a time. Stop at each phase gate and report.
2. Write the spec first, then failing tests for critical logic (policy, workflow, authz, risk, dedup, recovery), then the implementation.
3. Never delete or weaken tests to get a build to pass.
4. Do not add a dependency unless the PR or commit message justifies it.
5. Label every feature as **Implemented**, **Simulated** or **Planned**. Never present a mock as a real integration.
6. Validate all external and resolver input with Zod at the boundary.
7. Read `accountId` only from the Forge invocation `context`. Never trust an actor ID from a payload or a Rovo action input.
8. Every state change must:
   - check its guard (role, state, evidence, policy, expected version),
   - write an audit record,
   - emit a versioned domain event.
9. Events are delivered at least once. Every consumer must be idempotent (dedup by `eventId`).
10. Missing evidence is `UNKNOWN`. It never counts as low risk. A failed mandatory policy overrides the numeric score.
11. Correlation is not causation. A cause becomes `CONFIRMED` only when a human confirms it.
12. Never commit secrets. Webhook secrets are stored as Forge environment variables (`forge variables set --encrypt`).
13. Keep `docs/PROJECT_STATUS.md` updated at the end of each phase.

## Commands

```
nvm use                     # Node 24 (from .nvmrc)
npm ci && npm run frontend:install
npm test                    # vitest unit + integration
npm run test:coverage       # enforces >=90% branches on workflow/authz/configuration/policy
npm run verify              # typecheck + lint + coverage + frontend typecheck + build (same as CI)
npm run frontend:build      # MUST run before every forge deploy (deploy uploads static/frontend/build)
forge lint
forge deploy -e development
forge install -e development --site one-atlas-uydc.atlassian.net --product jira
forge tunnel                # local dev against the dev site
```

Demo/dev site: `one-atlas-uydc.atlassian.net` (Forge demo site, expires 2027-02-25).
