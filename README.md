# IncidentBridge AI

**Prevent. Detect. Coordinate. Resolve. Learn.**

IncidentBridge AI is an Atlassian Forge app for Jira Software (Codegeist 2026, *Apps for Software Teams*, plus the Rovo bonus). It connects these steps into one governed, audited loop:
- release risk;
- incident response with real Jira tasks;
- approved mitigation;
- **metric-verified recovery**;
- an incident **context graph**;
- postmortem learning that gates the next release.

> AI recommends. Policies govern. Humans authorize. Software executes.

**Status (2026-12-08):**
- 605 backend and 28 UI tests pass (`npm run verify`).
- The December upgrade (recovery engine, context graph, Rovo tools, scenarios B and C, dashboard) is implemented locally and **not yet deployed** to the dev site.

Details: [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) and [docs/upgrade/2026-12-enterprise-upgrade.md](docs/upgrade/2026-12-enterprise-upgrade.md).

## Features
| Feature | Status |
|---|---|
| ReleaseGuard: explainable risk score, unknown-as-risk, mandatory policy gates, distinct approvers, no self-approval | Implemented (verified on site) |
| Incident intelligence: signed ingestion, dedup, severity rules, deployment correlation as a **hypothesis**, evidence ranking | Implemented (verified on site) |
| Team Orchestrator: real Jira issues per team, links, blockers, status sync | Implemented (verified on site) |
| Governed mitigation: risk rating, approvals by policy, SoD, expiry, invalidation | Implemented |
| **Recovery Verification Engine**: per-service policies (5xx, p95/p99, CPU, memory, queue lag, availability, synthetic), healthy window, consecutive samples, regression, timeout, automatic reopen after a post-restore regression; IC still confirms | Implemented (local). Telemetry provider **Simulated** |
| **Incident Context Graph**: services, dependencies, teams, owners, deployments, PRs, commits, migrations, Jira issues, runbooks, similar incidents, each with an explicit basis | Implemented (local). Change metadata from scenarios is **Simulated** |
| Atlassian **Teamwork Graph** links (PRs and deployments linked to Jira issues, as the user) | Implemented, **not verified on site** (Preview API) |
| **Reliability Commander** (Rovo): 12 GET actions, including root-cause hypotheses, role-based response plan, release-gate explanation, postmortem summary | 8 actions verified in Rovo chat. The 4 new ones are tested in code; the chat evaluation is pending |
| **Reliability Impact Dashboard**: MTTA, MTTR, P1/P2, services, change failure rate, blocked releases, recovery success, reopens, cross-team activity, with filters | Implemented (local) |
| Demo scenarios A–G (deployment regression, DB migration failure, third-party outage, …) with expected outcomes, duplicate-run guard, one-click reset, telemetry profiles | Implemented (local). Events **Simulated** |
| Postmortems, prevention tasks, policy proposals, hash-chained audit trail | Implemented (verified on site) |
| Pull-based monitoring providers, Confluence runbook search, escalation timers | Planned |

## Quick start
```bash
nvm use                                  # Node 24 (.nvmrc). Forge CLI 16 rejects Node 26.5
npm ci && npm run frontend:install
npm run verify                           # typecheck + lint + tests with coverage + UI tests + UI build (same as CI)
npm run frontend:build                   # required before every deploy
forge lint
forge deploy -e development              # never production without the owner's approval
forge install -e development --site one-atlas-uydc.atlassian.net --product jira --upgrade
```

Step-by-step guides:
- [setup guide](docs/setup/getting-started.md) (Part 9 covers this upgrade and the environment variables);
- [judge guide](docs/submission/judge-guide.md);
- [demo video script (4:30)](docs/submission/video-script.md).

## Architecture
A modular monolith with a pure TypeScript domain:

```
src/modules/<context>/{domain,application}   release, risk, incident, orchestration, mitigation, recovery, learning, context, reporting
src/platform/                                policy, workflow, configuration, authorization, events, audit, demo
src/integrations/{forge,memory,simulated}    adapters (Forge storage, Jira, Queue, Teamwork Graph), test doubles, simulated provider
src/resolvers, src/triggers, src/agents      thin entry points; Rovo actions and deterministic advisor views
src/contracts                                Zod schemas for every resolver, action and ingestion input
static/frontend                              React + Atlaskit Custom UI
```

Diagram: [system architecture §8](docs/architecture/system-architecture.md).

## Documentation
- Product: [PRD](docs/product/PRD.md)
- Architecture:
  - [system and diagrams](docs/architecture/system-architecture.md)
  - [domain](docs/architecture/domain-model.md)
  - [events](docs/architecture/event-architecture.md)
  - [data model and storage](docs/architecture/data-model.md)
  - [platform verification](docs/architecture/platform-verification.md)
- Workflows: [release](docs/workflows/release.md), [incident](docs/workflows/incident.md), [mitigation](docs/workflows/mitigation.md), [recovery](docs/workflows/recovery.md)
- Specifications ([index](docs/specifications/README.md)):
  - [recovery verification](docs/specifications/recovery-verification.md)
  - [context graph](docs/specifications/context-graph.md)
  - [reliability dashboard](docs/specifications/reliability-dashboard.md)
  - [Rovo agent](docs/specifications/rovo-agent.md)
  - [demo environment](docs/specifications/demo-environment.md)
- API: [resolvers, Rovo actions, ingestion](contracts/api/resolvers.md), [events](contracts/events/README.md)
- [Security and threat model](docs/security/threat-model.md)
- [Testing strategy and E2E flows](docs/testing/test-strategy.md)
- [AI evaluation](docs/testing/ai-eval-report.md)
- [ADRs](docs/adr/README.md)
- [Backlog](docs/backlog.md)

## Known limitations
See [PROJECT_STATUS → Known limitations](docs/PROJECT_STATUS.md#known-limitations) and the [upgrade outcome](docs/upgrade/2026-12-enterprise-upgrade.md#4-outcome-2026-12-08). In short:
- Monitoring, CI/CD and QA sources are simulated and labelled.
- The recovery windows run in real time.
- Teamwork Graph data requires a connected development tool and an org-admin install.
- The answer quality of the agent is evaluated manually.
