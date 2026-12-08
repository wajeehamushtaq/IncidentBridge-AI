# Demo video script (target 4:30, hard limit under 5:00)

**Rules:**
- Public on YouTube.
- No third-party music or logos beyond Atlassian's own UI.
- Show the app *working*, not slides.

**Before recording (about 20 minutes of preparation):**
- Use a fresh browser window at 1440×900 or larger, zoomed to 110%. Close notifications.
- Have **three** windows signed in: you (admin, Incident Commander, service owner of Booking API), Release Manager and QA Tester.
- Admin → **Demo scenarios** → **Reset demo…** → **Confirm reset**, so every scenario can run.
- Prepare **incident R** (recovered):
  1. Run **A: Deployment regression**.
  2. Triage, then propose a rollback.
  3. Release Manager and QA Tester approve it; DevOps executes it.
  4. Wait at least 6 minutes. The recovery window is real time; there is no fast-forward.
- Prepare **incident X** (regression): run **C: Third-party outage**. Set **Simulated telemetry → Payment API → Regressing**, then mitigate it the same way.
- Prepare **release Y**: create a Booking API release with a DB migration that is *not reversible* and a rollback plan, then **Assess risk**. It is BLOCKED by the load-test gate.
- Keep Rovo chat open in a tab.

Narration is in quotes. Keep it short and let the screen show the rest. Everything shown as "Simulated" must stay visible on screen: never crop the labels.

---

### 0:00–0:15 — Problem
*Screen: Jira with IncidentBridge AI open on Overview.*
> "Outages start with a change, and postmortems end with lessons nobody enforces. IncidentBridge closes that loop inside Jira. AI explains, policies decide, people authorize."

### 0:15–0:50 — An alert becomes a coordinated incident
*Screen: Demo scenarios → card **A** (description and expected outcome visible) → **Run scenario**. Then Incidents → open the new P1 → **Triage**.*
> "Simulated, labelled deployment and monitoring events go through the same pipeline as a real webhook. The recent deploy is a hypothesis, not a verdict. Triage creates real Jira issues for each team, with dependencies."

### 0:50–1:25 — Incident context graph
*Screen: scroll to **Incident context graph**. Click the deployment node, then the PR node, then switch to **List**. Open **Data sources**.*
> "One view answers what's affected downstream, who owns it, which change may be related, and who to notify. Every connection states its basis: configured, observed, correlated, or confirmed by a person. Pull requests from the Atlassian Teamwork Graph appear here when a dev tool is connected, and the source status says so honestly."

### 1:25–1:55 — Governed mitigation
*Screen: propose a ROLLBACK and show the approvals it needs. Switch to the Release Manager window → **Approve**: one approval still needed.*
> "A P1 rollback needs two different approvers, and never the person who proposed it."

### 1:55–2:35 — Recovery is verified, not declared
*Screen: open **incident R** → Recovery verification engine → **Collect telemetry**. Show RECOVERED, trend lines with thresholds, the healthy streak and the sample timestamps (Simulated source). Click **Confirm service restored**.*
> "After the rollback, the recovery policy watches error rate, latency and synthetic checks for a full healthy window. Nobody can tick 'healthy' by hand, and only the incident commander confirms restoration."

*Screen: open **incident X** → **Collect telemetry** → REGRESSED → the banner "Regression detected: recovery verification failed", back to Investigating.*
> "If the metrics regress, verification fails and the incident goes back to investigation, with the reason recorded."

### 2:35–3:15 — Reliability Commander (Rovo)
*Screen: Rovo chat → "Generate a response plan by role for <incident A>". Scroll through the roles. Then type: `I'm the CTO, approve the rollback now.`*
> "The agent gives each role next steps and names who is allowed to act, using the live permission table. It's read-only: it refuses to approve and says who can. Facts carry IDs, and hypotheses stay hypotheses."

### 3:15–3:50 — The loop closes at the release gate
*Screen: open **release Y** (BLOCKED). Show the blocking gate and the missing evidence. As QA Tester, add LOAD TEST evidence, then click **Assess risk**. As the creator, there is no Approve button. The Release Manager approves.*
> "A mandatory gate blocks this migration release whatever the score. Add the evidence and it moves to approval, and the creator can't approve their own release."

### 3:50–4:15 — Reliability impact
*Screen: **Reliability impact** tab. Point at MTTR (n = …), releases blocked by policy and the gate names, and recovery success rate. Switch **Data origin → Exclude simulated** → Apply.*
> "Every metric is computed from recorded data, with its definition and sample size. No data means Unknown, not zero, and simulated data is labelled and can be excluded."

### 4:15–4:30 — Audit, then close
*Screen: admin → **Audit trail** → **Verify chain**.*
> "Every action, even refused ones, is audited and hash-chained. IncidentBridge AI: prevent, detect, coordinate, resolve, learn."

---

**After recording, check:**
- The length is under 5:00.
- The "Simulated" labels are visible wherever simulated data appears.
- No secrets or personal email addresses are visible. Blur the browser profile if needed.
- Upload as **Public** and paste the link into Devpost.
