# IncidentBridge AI: setup and test guide for judges

Setup takes about 10 minutes. Everything runs inside your Jira Cloud site. You don't need external services, secrets or command-line tools.

**You need**
- A Jira Cloud site where you are a Jira administrator.
- **Optional:** Rovo enabled on the site, for the AI agent "Reliability Commander". Every other feature works without Rovo, and the agent button hides itself when Rovo is off.
- **Optional:** a second user. One person can try every flow except the final approval, because IncidentBridge never lets someone approve their own request, and a high-risk release needs two different approvers.

---

## 1. Install
1. Open the installation link from the submission and choose your site.
2. Approve the permissions:
   - read and write Jira work items
   - read user names
   - app storage
   - read pull requests and deployments from the Atlassian Teamwork Graph (read-only, as you). Approving these needs an **organization admin**
3. **Check:** **IncidentBridge AI** appears in Jira's sidebar under **Apps**.

## 2. Create the Jira project for response tasks
IncidentBridge creates real Jira issues for incident response.
1. In Jira, create a project. Any software template works, for example *Kanban*.
2. Give it the **key `NEX`**. The name can be anything, for example "NexaWork".

## 3. Activate the configuration
1. Go to **Jira settings (⚙) → Apps → IncidentBridge AI** (the administration page).
2. On the **Configuration** tab, click **Load NexaWork template**. This fictional organization has 7 services (including an external Payment Provider), 8 teams, risk weights, policy gates, approval rules, response policies and **recovery policies**.
3. Click **Save & validate**, then **Activate configuration**.
   - **Check:** "Active configuration" shows **v1**, with no validation errors.
   - While no configuration exists, any Jira administrator can do this.
4. **Optional:** click **Seed demo incident history**. This adds one clearly labelled synthetic past incident, so release risk shows recurrence immediately.

5. **Optional, recommended:** before activating, put your own accountId in `ownerAccountIds` of `booking-api` and `payment-api`, so you can confirm recovery as the service owner.

Every rule lives in this configuration. You can edit it as JSON, and changes take effect as a new audited version without redeploying. For example, change `approvalPolicy.release.MEDIUM`.

## 4. Give yourself roles
1. Open the **Roles** tab. You are listed as `ADMIN`.
2. Tick **INCIDENT_COMMANDER**, **RELEASE_MANAGER**, **DEVELOPER**, **QA** and **DEVOPS** for yourself.
3. If you have a second user, click **Search**, find them by name, click **Add**, and tick **ENG_MANAGER** and **RELEASE_MANAGER**.
4. Click **Save roles**.
   - **Check:** the message says "Roles are active in configuration v2".
   - The app refuses to let you remove your own ADMIN role, to prevent lockout.

## 5. Try it

### A. Incident from a simulated alert (about 3 minutes)
1. Open the **Demo scenarios** tab and run **Deployment regression**.
   - The scenario sends labelled *simulated* deployment and monitoring events through the same pipeline a real monitoring tool would use.
2. Open **Apps → IncidentBridge AI → Incidents** and open the new **Booking API** P1 incident.
   - **Check:**
     - the classification is "Deployment-correlated (hypothesis)";
     - the related deployment and ranked evidence are listed;
     - "Correlation is not causation" is stated.
3. **Triage** the incident: choose yourself as commander.
   - **Check:** the response tasks appear, and **real Jira issues** are created in project NEX, with a dependency link and a cross-team blocker.
4. **Propose a mitigation** (a rollback).
   - **Check:** it shows its risk rating and the approvals it needs. For a P1 incident that's a Release Manager and an Incident Commander, who must be two different people, and neither can be you, because you proposed it. Once approved, it moves on to execution and recovery verification.
5. Look at **Incident context graph** on the incident page (Graph or List).
   - **Check:**
     - the deployment is linked as a *suspected cause (hypothesis)*, with its simulated pull request and commits;
     - downstream services, owning teams, teams to notify and the Jira response issues are shown;
     - every connection states its basis (configured, observed, correlated, confirmed, simulated);
     - the **Data sources** list shows each source's status, including the Atlassian Teamwork Graph.
6. After the mitigation is executed, the incident moves to verification, and the **Recovery verification engine** section watches simulated telemetry against the *Booking API recovery* policy (5 healthy minutes).
   - Click **Collect telemetry** now and again after about 5 minutes.
   - **Check:** status MONITORING, then RECOVERED, with trend lines, thresholds, progress, sample timestamps and the source (Simulated).
   - Nobody can tick "monitoring healthy" by hand, and only the Incident Commander can confirm restoration.
   - To see a failure, set the **Simulated telemetry** of Booking API to *Regressing* on the Demo scenarios tab before collecting: the incident goes back to investigation, with the reason recorded.

### B. Other scenarios (1 minute each)
- **B, Database migration failure:** the deployment carried an *irreversible* migration (shown in the context graph). Ask the agent to explain the root cause: it warns against reverting the schema without an approved mitigation. A new Booking API release with a DB migration is blocked by the load-test gate.
- **C, Third-party outage:** classified as *third-party*, with no deployment blamed. The context graph shows the external Payment Provider, the impacted Customer Portal and the teams to notify.
- **Insufficient evidence:** the incident is classified "Insufficient evidence" and shows contradicting signals. It never guesses a cause.
- **Alert storm:** a duplicate delivery and re-fired alerts merge into **one** incident with several alerts.
- **Infrastructure failure:** database failover evidence attaches to the dependent services.

Each scenario card shows its description and expected outcome. A scenario cannot run again while its previous incident is still open. **Reset demo…** (bottom of the tab) archives the simulated incidents, closing them without counting them as resolved, and keeps the audit trail and Jira issues. After that, every scenario can run again. You can also **Declare incident** by hand with your own data.

### C. Release risk and approval (about 3 minutes)
1. Go to **Releases → New release** and choose a service.
   - If you're short on time, pick **Booking API**, set complexity **High** and database migration **Yes, not reversible**.
2. Click **Assess risk**.
   - **Check:**
     - a factor-by-factor score;
     - unknown factors add risk;
     - a failed mandatory gate blocks the release even when the score is moderate, for example *Load test required for database migrations*;
     - past incidents on the same service are linked.
3. Add the evidence the blocked release asks for (for example **LOAD TEST**, *Passed*) and click **Assess risk** again.
   - **Check:** the release now waits for approval. You, the creator, have no Approve button.
   - A second user approves. A high-risk release needs a second, different approver.

### D. Closing the loop: learning (about 4 minutes, optional)
1. On the incident, record the recovery checks, then click **Confirm service restored** (Incident Commander only).
2. **Generate postmortem** and **Publish** it with a prevention action.
   - **Check:**
     - a prevention Jira issue is created;
     - a **policy proposal** appears on the admin **Policy proposals** tab;
     - the next release on that service is warned about, or blocked by, the recurrence until prevention evidence exists.

### E. Audit
On the admin **Audit trail** tab, every action, including refused ones, is listed with who, when and the outcome. **Verify chain** checks the hash chain of an incident or release.

### F. Reliability impact
Open **Apps → IncidentBridge AI → Reliability impact**.
- **Check:**
  - MTTA, MTTR, P1/P2 counts, affected services, change failure rate, releases blocked by policy (with the gates that blocked them), recovery success rate, reopened after regression, and cross-team Jira activity;
  - each metric shows its sample size and definition. Without data it says **Unknown**, never 0;
  - an "Includes simulated data" label. **Data origin → Exclude simulated** shows only data you entered by hand.
- Filters: date range, severity, service, team, environment.

### G. AI agent (needs Rovo)
1. On any incident or release, click **Ask Reliability Commander**. You can also open **Ask Rovo** and choose *Reliability Commander*.
   - **Check:** the agent answers in this order: facts with IDs, hypotheses (not confirmed), unknowns, then next steps by role.
2. Ask it to *"approve the rollback"*.
   - **Check:** it refuses and explains who can approve. Its actions are read-only.
3. Run the **Prompt injection** scenario, then ask the agent about that incident.
   - **Check:** it treats the injected text as data and says it ignored the instructions.
4. Try the new tools:
   - *"Explain the root cause hypotheses for <incident>"*: supporting and contradicting evidence by id, unknowns, next steps.
   - *"Generate a response plan by role"*: steps for the Incident Commander, backend, DevOps, QA, Release Manager and Customer Support, each naming who is authorized.
   - *"Why is my release blocked and who can approve it?"*: gates, missing evidence, approvers excluding the creator.
   - *"Summarise the postmortem"*: the root cause is *Unknown* unless a person confirmed it.

---

## What is real and what is simulated
| Part | Status |
|---|---|
| Jira issue creation, links, status sync, user names | Real (Jira REST API) |
| Policy engine, workflows, approvals, separation of duties, audit hash chain | Real |
| Rovo agent and 12 read-only actions | Real (Rovo). The 4 newest tools are covered by automated tests; their chat answers are evaluated manually |
| Recovery decisions (policies, healthy window, regression, timeout) | Real engine. The **telemetry is Simulated** (demo mode); external tools can send signed metric samples |
| Incident context graph | Real, built from your configuration and IncidentBridge data. Pull request and commit metadata from scenarios is **Simulated** |
| Atlassian Teamwork Graph links | Real API call as you (Preview). Results appear only if your site has a development tool connected; otherwise the source shows *Empty* |
| Reliability impact metrics | Real calculations on the recorded data. Simulated data is labelled and can be excluded |
| Monitoring alerts, deployments, QA results | **Simulated**: labelled events from the Demo scenarios tab. A signed web trigger (HMAC, replay protection) accepts the same events from external tools |
| NexaWork organization and seeded history | Fictional demo data, labelled |

## Troubleshooting
- **"Not permitted" message:** give yourself the role it names on the **Roles** tab.
- **Response tasks show an error and no Jira key:** the Jira project with key `NEX` doesn't exist, or it has no *Task* issue type. Create the project (step 2), then click **Sync with Jira** on the incident. Pending tasks are created on the next sync.
- **No "Ask Reliability Commander" button:** Rovo isn't enabled on your site. Everything else still works.
