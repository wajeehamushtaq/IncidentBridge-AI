# Spec C2: Incident Context Graph (Organizational Context)

## Goal
For any incident, answer these questions with evidence:
- which services are affected, and which teams and people own them;
- which deployments, pull requests or migrations may be related;
- which Jira issues are connected, and which runbooks apply;
- who should be notified, what is downstream, and whether this has happened before.

## Sources (each reports AVAILABLE, EMPTY, UNAVAILABLE or NOT_CONFIGURED)
| Source | Data | Basis on edges | Status |
|---|---|---|---|
| Configuration registry | Services, external dependencies (`kind: EXTERNAL`), owner teams, owner accountIds, `dependsOn`, runbook URLs | CONFIGURED | Implemented |
| Incident aggregate | Observed services, alerts, incident commander | OBSERVED | Implemented |
| Deployment correlation | Deployments in the correlation window; suspected and confirmed causes | CORRELATED (hypothesis) or CONFIRMED (a person decided) | Implemented |
| Deployment change metadata | Pull requests, commits and DB migrations reported with `DeploymentEvent.changes` | SIMULATED (simulated pipeline) | Implemented (**Simulated** source) |
| Releases | The release behind a deployment and its Jira issues (verified in Jira as the user when linked) | OBSERVED | Implemented |
| Team Orchestrator | **Real** Jira response tasks created by IncidentBridge, the project and the assigned team | OBSERVED | Implemented (verified on site in Phase 4) |
| Mitigations, published postmortems | Proposals; similar past incidents (similarity score) | OBSERVED / DERIVED | Implemented |
| **Atlassian Teamwork Graph** | Pull requests and deployments linked to the connected Jira issues, **as the current user** | TEAMWORK_GRAPH | Implemented, **not yet verified on the site** (Preview API; needs the two `read:graph:*` scopes, an org-admin install, and data from a connector) |
| Confluence search | — | — | **Planned**. It needs `app.compatibility` with Confluence, a Confluence install and `search:confluence`. Runbooks are configured URLs for now |

The local graph is never called "Teamwork Graph". Only nodes and edges returned by the Teamwork Graph API carry the `TEAMWORK_GRAPH` basis.

## Rules
- **Correlation is not causation:** a deployment links to the incident as `SUSPECTED_CAUSE` (CORRELATED, with confidence and supporting/contradicting counts) until a person confirms it. A confirmed cause becomes `CONFIRMED_CAUSE` (CONFIRMED). Rejected hypotheses get no cause edge.
- **Impact** (`computeImpact`, pure, breadth-first, deterministic):
  - downstream = services that transitively depend on an observed service ("may be affected");
  - upstream = transitive dependencies ("candidate upstream causes");
  - teams to notify = owner teams of observed and downstream services.
- **Bounds:** at most 120 nodes; Teamwork Graph is queried for at most 5 Jira issues, at most 10 results each (the API caps pages at 25), with an 8 s timeout and a 5 min per-user cache in KVS.
- **Security:**
  - `context.get` needs a role (`context.get` + `incident.get`), and each optional source keeps its own authorization.
  - Untrusted titles are sanitized; only https URLs become links.
  - `cloudId` comes from the Forge invocation context, never from the payload.

## UI
On the incident page:
- an answers panel;
- an interactive SVG graph (deterministic radial layout; nodes are keyboard-focusable buttons; a selected node shows its attributes, an "Open in Jira" or resource link, and each connection's basis and evidence);
- a **List** view (a table of all connections with basis and evidence);
- a legend;
- the per-source status list.

## Tests
- `tests/unit/modules/context/graph.test.ts`: impact, edge bases, simulated labels, Teamwork Graph attachment, bounds, parser.
- `tests/integration/context-graph.test.ts`: real services, the cause decision, fake Teamwork Graph AVAILABLE/UNAVAILABLE/not called, authorization.
- `static/frontend/tests/context-graph.test.tsx`: answers, node details, list view, error state, axe.

**The fake gateway in the tests is not a verification of the live API.**
