# Spec G — IncidentMemory and Continuous Learning

## Business requirements
- BR-G1. Every significant incident produces structured learning.
- BR-G2. That learning automatically raises scrutiny of future similar releases. **This closes the loop.**
- BR-G3. AI and the app may propose stricter policies, but only an admin can activate one.

## Functional requirements
| ID | Requirement |
|---|---|
| FR-G1 | Generate a structured postmortem draft deterministically from the incident data: summary, timeline from the audit, ranked evidence, hypotheses vs confirmed root cause, mitigation, recovery checks. Humans edit it and publish |
| FR-G2 | Record the confirmed root cause and contributing factors, plus tags from a controlled vocabulary that the admin configures, such as `db-connection` and `config-change` |
| FR-G3 | Create preventive actions as Jira issues, each optionally carrying a `releaseRequirement` such as "LOAD_TEST required for Booking API db-connection changes" |
| FR-G4 | Find similar incidents by Jaccard similarity on (services ∪ tags) of at least 0.3, ranked by score then recency. This is deterministic |
| FR-G5 | Detect recurrence: ≥2 incidents with the same service+tag in 180 days |
| FR-G6 | Enrich release risk: the `historical_recurrence` factor and gate G2 read the open prevention actions and recurrence index |
| FR-G7 | Raise policy improvement proposals when a published postmortem has a `releaseRequirement`. A `PolicyProposal` (DRAFT) appears for the admin, who reviews the diff and activates it |
| FR-G8 | (Stretch) Publish to Confluence in a configured space. Only after the scopes and API are verified |

## Implementation decisions (Phase 5)

- **One postmortem per incident** (key = incidentId). It can be generated once the incident is RESTORED or CLOSED.
- **The draft** is built from recorded facts: the audit timeline, evidence, hypotheses with their statuses, and the mitigation summaries. Only a human-CONFIRMED cause pre-fills the root cause.
- **Publishing requires** a root cause (at least 10 characters), at least one tag from the controlled vocabulary, and at least one prevention action.
- **Side effects of publication** run in the `PostmortemPublished` consumer (`applyPublished`, idempotent):
  1. upsert per-service history for ReleaseGuard;
  2. create one Jira prevention task per action, owned by the service's owner team (stable id `incident:prevention:<action>`);
  3. create a PolicyProposal for each action with a release requirement (the gate applies to the service, with the postmortem's tags).
- **When a prevention task reaches DONE in Jira**, the reconcile hook marks the action DONE and updates history, so ReleaseGuard gate G2 is satisfied.
- **Policy proposals** can only be activated by an ADMIN who is also a Jira admin. Activation goes through `ConfigurationService.activateDerived` (same validation, versioning and audit as any configuration change). Applying the same proposal twice changes nothing.
- **Similarity:** Jaccard over services ∪ tags, at least 0.3, ties broken by recency. **Recurrence:** at least 2 published postmortems with the same service and tag within 180 days.
- **Deferred:** Confluence publication (G-4).

## Acceptance criteria
- **Given** a published postmortem for the Booking API pool exhaustion, tagged `db-connection`, with an open prevention action, **When** a new Booking API release tagged `db-connection` is assessed, **Then** `historical_recurrence` > 0, a warning links the postmortem, and gate G2 is evaluated.
- **Given** a PolicyProposal, **When** a non-admin tries to activate it, **Then** the result is FORBIDDEN and audited. **When** an admin activates it, **Then** a new PolicyVersion becomes active, PolicyActivated is emitted, and the next assessment uses it.
- **Given** the Rovo agent suggests a policy, **Then** there is no write path: the agent has GET-only actions.

## Test scenarios
- Unit: similarity, recurrence window edges, enrichment, proposal-to-activation authz.
- E2E: "historical incident feedback into future releases" (Scenario 2 → Scenario 1 loop).

## Definition of Done
Common DoD, plus the loop demonstrated in the demo video.
