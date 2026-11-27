# Product Requirements Document — IncidentBridge AI

**Tagline:** Prevent. Detect. Coordinate. Resolve. Learn.
**Category:** Release reliability and incident orchestration for software teams (Atlassian Forge, Jira Software).
**Status:** Phase 0 draft, awaiting review.

## 1. Problem

Release risk, incident response and post-incident learning usually sit in separate tools and separate meetings. Lessons from one incident seldom change how the next release is gated. Teams also lose time working out who owns which part of an incident, whether recovery has really been verified, and who approved which mitigation.

## 2. Differentiator: the closed reliability loop

```mermaid
flowchart LR
  R[Release assessed] --> D[Deployed]
  D --> I[Incident detected & correlated]
  I --> O[Response tasks in Jira]
  O --> M[Mitigation approved by humans]
  M --> V[Recovery verified by evidence]
  V --> P[Postmortem + preventive actions]
  P -->|recurrence signals, policy proposals| R
```

Findings from past incidents and preventive actions still open become inputs to future release risk scores and gates. An admin must approve any policy change before it takes effect.

## 3. Personas (MVP focus in bold)

| Persona | Primary need |
|---|---|
| **Release Manager** | Know whether a release is safe, which evidence is missing, and approve or block it |
| **Incident Commander** | Coordinate the response, approve recovery, close the incident |
| **Developer / Service Owner** | Know their tasks, confirm service health, carry out the mitigation |
| **QA Engineer** | Provide test and regression evidence |
| **Admin** | Configure services, teams, roles and policies |
| DevOps/SRE, Ops | Ingest alerts and deployments, carry out the mitigation |
| Eng/Product Manager, CRM, Security | View-only dashboard and impact (post-MVP role-specific views) |

## 4. Goals and non-goals

**Goals (MVP)**
1. Block a high-risk release when required evidence is missing or a historical recurrence is found, and explain why.
2. Turn a monitoring alert into a single deduplicated incident, with deployment correlation labelled as correlation.
3. Create real, linked Jira tasks for each responsible team, without duplicates.
4. Govern mitigation: proposal, approval with separation of duties, execution evidence.
5. Gate restoration on configurable verification checks and Incident Commander confirmation.
6. Record an append-only audit trail of every decision.
7. Produce a postmortem and preventive Jira tasks, and feed recurrence into future risk scores.
8. Provide a Rovo agent that explains context with citations and never authorizes anything.

**Non-goals (MVP)**
- Running real infrastructure changes such as rollbacks.
- Replacing Jira Service Management incident features.
- Legal immutability or regulatory compliance claims.
- Real monitoring or CI integrations. A **signed simulator** stands in for them and is labelled as such.
- Any claim of measured improvement.

## 5. MVP scope

| Module | In MVP | Deferred |
|---|---|---|
| A ReleaseGuard | Register a release, attach evidence, deterministic risk score with factors, mandatory gates, approval with separation of duties, deployment events (simulated) | Deeper Jira release (fixVersion) analytics, business-calendar rules |
| B Incident Intelligence | Manual declaration, signed alert ingestion, dedup, severity map, deployment correlation, evidence ranking, insufficient-evidence state | Jira-event-based detection (stretch) |
| C Team Orchestrator | Response policy maps to linked Jira tasks (idempotent), assignment, acknowledgement through Jira status, blockers from dependencies | Escalation timers, Jira notify API |
| D Mitigation | Proposals (rollback, forward fix, feature disable, operational), risk note, required approvers, approve or reject, invalidation when evidence changes, expiry, execution evidence | Multi-stage approvals |
| E RecoveryGuard | Configurable checks (monitoring, QA, owner, mitigation), readiness, IC authorization, reopen | Automatic health probes |
| F AuditTrail | App-level append-only records with correlation ID and policy version | Export, retention automation |
| G IncidentMemory | Postmortem stored in the app, preventive Jira tasks, similarity by service and tags, recurrence feeding risk, policy proposals | Confluence publishing (stretch) |
| H Administration | Services, teams, role assignments, severity map, risk weights, gates, recovery requirements, demo seed and reset | Import/export, multi-project mappings beyond one |
| Rovo | "Reliability Commander" agent with GET-only actions | Write actions, skills |

## 6. Non-functional requirements

- **Security:** see `docs/security/threat-model.md`. Least-privilege scopes, server-side authz, HMAC ingestion.
- **Reliability:** idempotent consumers, optimistic concurrency, reconciliation with Jira.
- **Performance:** each resolver must respond in under 25s (platform limit). Target p95 below 3s on demo data.
- **Accessibility:** use Atlaskit components with keyboard navigation and visible focus, and aim for WCAG 2.1 AA contrast.
- **Every screen** handles loading, empty, error, permission-denied and partial-data states.
- **Honesty:** the UI marks simulated data sources. Dashboards show only recorded events.

## 7. Demo scenarios (fictional NexaWork)

1. **Prevented release.** The release is blocked because load-test evidence is missing and a past pool-exhaustion incident recurs. Once evidence and approvals are added, it becomes eligible.
2. **Deployment-related P1.** The flow runs correlation, tasks, rollback approval and QA verification, then the IC restores service, then a postmortem and prevention follow.
3. **Infrastructure incident.** There is no recent deploy, so no release is blamed.
4. **Insufficient or contradictory evidence.** The incident is marked uncertain and the agent recommends further investigation.
5. **Governance.** An unauthorized approval or an attempt to bypass recovery is rejected and audited.
6. **Duplicate alerts.** The same alert arriving three times produces one incident and one task set.

Scenarios 1, 2, 5 and 6 form the primary demo path. Scenarios 3 and 4 are lighter variants.

## 8. Success criteria for the submission

- Scenarios 1, 2, 5 and 6 run end to end on a development site from the seed script.
- The critical policy, workflow and authorization logic reaches at least 90% branch coverage.
- An installation link, a demo video under 5 minutes, and Devpost content that matches what was actually built.

## 9. Alignment with the Codegeist judging criteria (official rules, five equally weighted criteria)

| Criterion | How we address it |
|---|---|
| Technological Implementation (also the first tie-breaker) | Real Jira issue creation, async events, a policy engine, and configuration that lets judges run their own scenarios (no single hardcoded path) |
| Design | A coherent workspace flow: dashboard → release → incident → recovery → learning, built with Atlaskit |
| Potential Impact | A specific audience (release managers, ICs, service owners) and a specific problem (lessons that never reach release gates) |
| Innovation | The closed loop from postmortem to release gate, with governed AI |
| Presentation | A video under 5 minutes that runs the loop end to end (Scenarios 2 → 1) |

## 10. Open items

- Provision a site with Rovo (see `docs/setup/getting-started.md`).
- Judges' sites may lack Rovo. The core features must not depend on it, and the judge instructions must explain this.
