<img width="1024" height="1024" alt="0ac3d6d6-df37-4dbc-aead-625803012d08" src="https://github.com/user-attachments/assets/115fdcfe-bb5a-417f-9383-9eb812b980b2" />

# IncidentBridge AI

**Prevent. Detect. Coordinate. Resolve. Learn.**

IncidentBridge AI is a Jira app, built on Atlassian Forge, that follows an outage from the release that caused it to the lesson that stops it from happening again.

Most teams handle incidents as a series of separate steps:
- An alert fires in one tool.
- People coordinate in chat.
- Someone says "looks fixed" based on a dashboard they glanced at.
- The postmortem lists good action items that are forgotten by the next sprint.

The same kind of release then causes the same kind of outage a month later.

IncidentBridge turns that into one loop inside Jira:

```
release → incident → mitigation → verified recovery → postmortem → next release
```

The rule behind every feature: **AI recommends, policies decide, people approve.** The AI never approves anything, and the server checks every action, whatever the UI shows.

Built for **Codegeist 2026** (Apps for Software Teams, plus the Rovo agent bonus).

---

## What it does

**Release risk (ReleaseGuard)**
- Each release gets a risk score that explains itself factor by factor.
- Anything a release doesn't declare counts as *unknown*, never as safe.
- Mandatory policy gates (for example "database migrations need a load test") block a release whatever its score.
- Approvals must come from different people, and the release creator can never approve their own release.

**Incident intelligence**
- Alerts arrive through a signed (HMAC) web trigger. They are de-duplicated, given a severity by configurable rules, and turned into incidents.
- A recent deployment is linked as a *hypothesis*, never as the confirmed cause. Only a person can confirm a cause.

**Team coordination**
- Triage creates real Jira issues for each team (development, ops, QA, customer comms…), with dependency links and cross-team blockers.
- Their status is synced back to the incident.

**Governed mitigation**
- A rollback or fix is proposed with a risk rating, and approved by the roles the policy requires for that severity. A P1 needs a Release Manager *and* an Incident Commander.
- The person who proposed it can't approve it.
- Approvals expire, and are reset when new evidence arrives.

**Recovery verification**
- After a fix, a per-service recovery policy watches error rate, latency, availability, queue lag and synthetic checks for a full healthy window.
- Nobody can tick "healthy" by hand.
- If the metrics regress, verification fails and the incident goes back to investigation automatically.

**Incident context graph**
- One view of the affected services, their dependencies, owners and teams, related deployments, pull requests and commits, Jira issues and similar past incidents.
- Every link states why it exists: configured, observed, correlated or confirmed.
- Pull requests and deployments linked to Jira issues can also come from the Atlassian Teamwork Graph.

**Learning loop**
- Postmortem drafts are built from the recorded timeline.
- Prevention actions become Jira tasks. Open ones keep raising the risk of future releases on that service.
- Release requirements become policy proposals that an admin must activate.

**Reliability Commander (Rovo agent)**
- A read-only agent with 12 actions. It explains incidents (facts, hypotheses, unknowns), root-cause hypotheses, role-based response plans, release gates and postmortems.
- It names who is allowed to act, using the same permission table as the server. Ask it to approve something and it refuses.

**Reliability impact dashboard**
- MTTA, MTTR, change failure rate, releases blocked by policy, recovery success and reopen rates.
- Every number shows its definition and sample size. No data shows as *Unknown*, never as zero.

**Audit trail**
- Every action, including refused ones, is written to a hash-chained audit log that can be verified from the admin page.

## What's real and what's simulated

I want to be upfront about this, because a demo app can easily look more connected than it is.

| Part | Status |
|---|---|
| Jira issues, links, status sync, user names | **Real** (Jira REST API) |
| Policies, approvals, workflow guards, audit trail, storage | **Real** (Forge, enforced on the server) |
| Rovo agent and its actions | **Real** (it reads live app data) |
| Atlassian Teamwork Graph links | **Real API call** (Preview). It only returns data on sites with a connected development tool |
| Monitoring telemetry, CI/CD deployments, QA results in the demo | **Simulated**, and labelled as such in the UI |
| NexaWork, the demo company | Fictional |
| Pull-based monitoring providers, Confluence runbook search, escalation timers | Planned |

The demo scenarios send their events through the same pipeline as a real signed webhook, so nothing downstream is hard-coded. You can also enter your own services, policies and incidents through the UI.

## Getting started

- **Run it locally and deploy to your own site:** [docs/setup/local-setup.md](docs/setup/local-setup.md)
- **Install it and try the demo flow (for judges and testers):** [docs/submission/judge-guide.md](docs/submission/judge-guide.md)

Short version:

```bash
nvm use                              # Node 24
npm ci && npm run frontend:install
npm run verify                       # typecheck, lint, tests with coverage, UI tests, UI build
npm run frontend:build
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

## How it's built

A modular monolith in TypeScript. The domain logic is plain TypeScript with no Forge imports, so most of it can be tested without the platform.

```
src/modules/<context>/{domain,application}   release, risk, incident, orchestration, mitigation, recovery, learning, context, reporting
src/platform/                                policy, workflow, configuration, authorization, events, audit, demo
src/integrations/{forge,memory,simulated}    Forge storage, Jira, queues, Teamwork Graph; in-memory test doubles; simulated telemetry
src/resolvers, src/triggers, src/agents      thin entry points: Custom UI resolvers, web/scheduled triggers, Rovo actions
src/contracts                                Zod schemas for every resolver, action and ingestion input
static/frontend                              React + Atlaskit Custom UI
```

Some decisions that shaped it:
- **The frontend is untrusted.** Every transition checks the role, the state, the evidence, the policy and the expected version on the server.
- **Identity comes only from the Forge invocation context.** An account ID in a request or a Rovo prompt is ignored.
- **Every state change writes an audit record and emits a versioned domain event.** Consumers are idempotent, because events can arrive more than once.
- **Missing evidence is UNKNOWN**, and a failed mandatory gate always overrides the score.

**Tech:**
- Atlassian Forge (Node.js 24 runtime), Custom UI, Forge KVS and Custom Entity Store, Forge Events;
- Jira REST API, Teamwork Graph, Rovo (`rovo:agent`, `action`);
- React, Atlaskit, Zod;
- Vitest, ESLint, Prettier, GitHub Actions with a gitleaks secret scan.

**Testing:** 605 backend tests and 28 UI tests. Coverage is enforced at 90% or more of branches for workflow, authorization, configuration and policy. End-to-end suites cover the main flows: release gate, incident to recovery, AI governance, demo scenarios and the dashboard.

## Documentation

- [Product requirements](docs/product/PRD.md)
- Architecture: [system](docs/architecture/system-architecture.md), [domain model](docs/architecture/domain-model.md), [events](docs/architecture/event-architecture.md), [data model](docs/architecture/data-model.md)
- Workflows: [release](docs/workflows/release.md), [incident](docs/workflows/incident.md), [mitigation](docs/workflows/mitigation.md), [recovery](docs/workflows/recovery.md)
- [Specifications](docs/specifications/README.md), including [recovery verification](docs/specifications/recovery-verification.md), the [context graph](docs/specifications/context-graph.md), the [dashboard](docs/specifications/reliability-dashboard.md) and the [Rovo agent](docs/specifications/rovo-agent.md)
- API: [resolvers, Rovo actions and ingestion](contracts/api/resolvers.md), [events](contracts/events/README.md)
- [Security and threat model](docs/security/threat-model.md)
- [Test strategy](docs/testing/test-strategy.md) and [AI evaluation](docs/testing/ai-eval-report.md)
- [Architecture decision records](docs/adr/README.md)
- [Privacy policy](docs/submission/privacy-policy.md)

## Known limitations

- Recovery windows run in real time, with no fast-forward. A demo recovery takes about 6 minutes.
- Teamwork Graph data needs a connected development tool, and an org admin to approve the read-only graph scopes.
- The Rovo agent's answers are checked by hand against a written evaluation set, not guaranteed. Its wording varies between runs.
- On free developer sites, Rovo chat may not be available.

More detail is in [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).
