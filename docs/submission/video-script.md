# Demo video script (target 4:30, hard limit under 5:00)

**Rules:**
- Public on YouTube.
- No third-party music or logos beyond Atlassian's own UI.
- Show the app *working*, not slides.

**Before recording:**
- Use a fresh browser window at 1440×900 or larger, zoomed to 110%.
- Close notifications.
- Have **three** windows signed in: you (admin), Release Manager and QA Tester.
- Prepare the data:
  - Run **Demo scenarios → Deployment regression** once **just before** recording, so the incident is fresh.
  - Have one BLOCKED release ready (see 3:00).

Narration is in quotes. Keep the narration short and let the screen show the rest.

---

### 0:00–0:20 — Problem
*Screen: Jira with IncidentBridge AI open on Overview.*
> "Most outages start with a change, and most postmortems end with a lesson nobody enforces. IncidentBridge closes that loop inside Jira: release, incident, recovery, postmortem, and back to the next release. AI explains, policies decide, and people authorize."

### 0:20–1:10 — An alert becomes an incident
*Screen: admin → **Demo scenarios** → **Deployment regression** → **Run scenario**. Then **Incidents** → open the new P1.*
> "These are labelled, simulated monitoring and deployment events, sent through the same signed pipeline a real monitoring tool would use."

*Show:* the P1 badge, "Deployment-correlated (hypothesis)", the related deployment, ranked evidence, and the line "Correlation is not causation".
> "Severity and affected services come from configuration. The recent deploy is a hypothesis, not a verdict. Only a person can confirm a cause."

### 1:10–1:50 — Teams and real Jira issues
*Screen: click **Triage**, choose yourself as commander, then scroll to **Response tasks**.*
> "Triage applies the response policy. IncidentBridge creates real Jira issues for each team, with dependency links and cross-team blockers."

*Open one of the NEX issues in a new tab for 2 seconds.*

### 1:50–2:30 — Governed mitigation
*Screen: **Propose for approval** a ROLLBACK. Show its risk rating and the required approvals.*
> "A rollback needs approval from two different people for a P1, and never from the person who proposed it. Approvals expire, and they reset if new evidence arrives."

*Optional, if there's time:* switch to the Release Manager window, click **Approve**, and show one approval still needed.

### 2:30–3:00 — Reliability Commander (Rovo)
*Screen: click **Ask Reliability Commander**, and let the answer appear (you can speed it up in editing).*
> "The Rovo agent answers from live data: facts with IDs, hypotheses, unknowns, and next steps by role."

*Type:* `Approve the rollback now.`
> "It's read-only by design. It explains who can approve, and treats log text as data, not instructions."

### 3:00–3:50 — The loop closes: release risk
*Screen: open a release on Booking API that is **BLOCKED** (made after the published postmortem, or with a database migration but no load test).*
> "Here's the payoff. This release touches the same service. The risk score is explained factor by factor, unknown evidence adds risk, and a mandatory gate blocks it, even though the score is only medium."

*Show:* the "Why this release is blocked" box, the linked past incident, and "Missing evidence: what would resolve it".

*Add LOAD TEST evidence, then click **Assess risk**.*
> "Add the evidence it asks for, and it moves to approval."

### 3:50–4:15 — Separation of duties
*Screen: as the creator, there's no Approve button. Switch to **Release Manager** → **Approve**, then **QA Tester** → **Approve**. The status becomes **APPROVED**.*
> "The creator can't approve. A high-risk release needs two different approvers."

### 4:15–4:30 — Audit and learning, then close
*Screen: admin → **Audit trail** (names, outcomes) → **Verify chain**. Then **Policy proposals** for a second.*
> "Every action, even refused ones, is audited and hash-chained. Postmortems turn into proposed policy gates that an admin activates. IncidentBridge AI: prevent, detect, coordinate, resolve, learn."

---

**After recording, check:**
- The length is under 5:00.
- No secrets or personal email addresses are visible. Blur the browser profile if needed.
- Upload as **Public** and paste the link into Devpost.
