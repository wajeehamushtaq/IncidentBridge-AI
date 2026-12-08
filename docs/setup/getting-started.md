# Getting Started: Local Setup and Atlassian Site (Beginner Guide)

Follow these steps once, in order. Each step says how to check that it worked. Allow about 30–45 minutes.

**Commands:** type them in the macOS **Terminal** app (or the VS Code terminal: *View → Terminal*). Type or paste each line on its own and press Enter.

---

## Part 1: Switch Node.js to version 24

**Why:** your Mac's default Node.js is v26.5.0. The Forge CLI refuses to run on it and asks for 22.x or 24.x. Forge apps also run on Node 24 in the cloud (`nodejs24.x`), so using 24 locally keeps the two identical.

You already have **nvm** (Node Version Manager) installed and loaded from `~/.zshrc`.

1. **Install Node 24:**
   ```bash
   nvm install 24
   ```
   Expected output ends with something like `Now using node v24.x.x (npm v11.x.x)`.

2. **Make Node 24 the default** for every new terminal:
   ```bash
   nvm alias default 24
   ```
   Expected: `default -> 24 (-> v24.x.x)`.

3. **Close the terminal and open a new one** so the change takes effect. Then check:
   ```bash
   node -v
   ```
   Expected: `v24.x.x`. If you still see `v26.5.0`, there is a second Node install that comes earlier in your PATH. Run `which node`. It should print a path containing `.nvm`. If it prints `/usr/local/bin/node`, tell Claude and we'll fix the PATH order.

4. **Reinstall the Forge CLI under Node 24.** Global tools are installed per Node version.
   ```bash
   npm install -g @forge/cli@latest
   forge --version
   ```
   Expected: a version number (16.x or newer) and **no** "Unsupported Node.js version" error.

5. **Check that you are still logged in to Forge:**
   ```bash
   forge whoami
   ```
   Expected: `Logged in as Wajeeha Mushtaq (...)`. If it says you are not logged in, run `forge login`. It asks for your email and an **API token**:
   1. Open https://id.atlassian.com/manage-profile/security/api-tokens.
   2. Click **Create API token**, name it `forge-cli`, and copy it.
   3. Paste the token when `forge login` asks.

   Never paste this token into chat, code or commits.

✅ **Part 1 is done** when `node -v` shows v24 and `forge whoami` shows your name without warnings.

---

## Part 2: Get an Atlassian site with Jira **and Rovo**

**Why:** Forge apps run *inside* an Atlassian cloud site (`something.atlassian.net`). We need Jira Software to create tasks and **Rovo** to test the Reliability Commander agent (the "Best Agents" bonus prize).

> ⚠️ **Known issue (Oct 2026):** developers on the community forum report that the **free developer site** shows Rovo as "enabled" in admin, but **Rovo Chat never appears** and agents can't be used ([forum thread](https://community.developer.atlassian.com/t/rovo-chat-agents-not-available-on-free-developer-site-for-codegeist-2026/103526)). No Atlassian staff answer has been posted yet. So we use a **Forge demo site** first (Option A). It reportedly includes Rovo. The free developer site (Option B) is the backup.

### Option A (recommended): Forge demo site, created from the terminal

The Forge CLI has a built-in command for this. Its existence was confirmed on your machine: `forge site provision` ("provision a demo site for development and testing"). According to the Forge docs, as quoted on the forum, the demo site includes **enterprise editions of Jira, Confluence, Jira Service Management and Rovo**. It lasts **90 days** by default, and each developer can have **one**.

1. Finish Part 1 first, so Node 24 is active.
2. Run:
   ```bash
   forge site provision
   ```
   Answer the prompts. It prints your demo site URL (`https://<name>.atlassian.net`). **Copy that URL into a note.** If it says *no sites available*, wait a few hours and try again, or use Option B for now.
3. Open the URL in your browser and log in with the same Atlassian account.
4. **Check Rovo:** in Jira, look for **Rovo / Chat** in the top navigation, or the Rovo icon at the top right. If you can open Rovo Chat and type a message, Rovo works. ✅
5. **Create a Jira Software project** for the demo:
   1. In Jira, click **Projects → Create project**.
   2. Choose **Software development → Kanban** (or Scrum).
   3. Choose a **team-managed** or **company-managed** project. **Company-managed** is preferred.
   4. Name it **NexaWork Reliability** with key **NEX**.

   Our app will create its tasks here.
6. Send Claude the **site URL** and the **project key** (`NEX`). Do **not** send passwords or tokens.

> 📅 **Timing:** a demo site provisioned on Nov 28 expires around Feb 26, 2027. Judging ends Feb 3, 2027, so the site lasts long enough. Judges test on **their own** sites through the installation link, not on yours.

### Option B (backup): Free Atlassian Cloud developer site

1. Go to https://www.atlassian.com/ondemand/signup/form?developer=true ("Cloud Developer Bundle").
2. Log in with your Atlassian account, choose a site name (e.g. `incidentbridge-dev`), and create the site. It includes Jira, Jira Service Management and Confluence, free.
3. **Try to activate Rovo:**
   1. Go to https://admin.atlassian.com.
   2. Select your organization.
   3. Look for **Rovo** (or **Apps / Products → Rovo**, or **Atlassian Intelligence**) and choose **Activate** or **Start trial**. A community answer points to `admin.atlassian.com/rovo` with a 30-day trial. The menu labels change often, so look around for "Rovo".
4. Check for Rovo Chat in Jira, as in Option A step 4. If it is **not** there, this is the known issue. Tell Claude: the app still works without Rovo, and we will keep trying Option A or ask on the forum.
5. Create the **NEX** Jira Software project, as in Option A step 5.

### Extra test users (needed for the separation-of-duties demo)

Our app enforces separation of duties: the person who requests an approval cannot approve it. To demo this you need **2–3 Atlassian accounts** on the site.

1. In Jira, go to **⚙ Settings → User management** (this opens admin.atlassian.com) **→ Invite users**.
2. Invite 2 email addresses you control. Gmail "plus" addresses such as `you+qa@gmail.com` and `you+ic@gmail.com` often work, because they deliver to your inbox.
3. Give them access to Jira.

---

## Part 3: GitHub repository (already done ✅)

- Repo: https://github.com/wajeehamushtaq/IncidentBridge-AI (private, currently empty).
- This folder is already connected to it as `origin`. Claude will **ask before** the first push.

---

## Part 4: Register the app with Atlassian (one time, about 5 minutes)

**Why you, and not Claude:** registering creates the app in your Atlassian developer account and asks you to **accept Atlassian's Developer Terms**. That is a legal agreement, so you should read and accept it yourself. Forge also requires every app to belong to a **Developer Space**, and your account doesn't have one yet.

1. Open the terminal **in the project folder**:
   ```bash
   cd ~/Desktop/incidentbridge-ai
   node -v          # must show v24.x.x
   ```
2. Run:
   ```bash
   forge register "IncidentBridge AI"
   ```
3. Answer the prompts:
   - **Developer Space.** If it offers to create one, accept and name it, e.g. `Wajeeha Dev`. If it says you have none and gives a link, open the link (developer.atlassian.com → *Developer console*), create a Developer Space there, then run step 2 again.
   - **Terms.** Read them and accept them if you agree.
4. Expected result: a message that the app was registered. The `id:` line in `manifest.yml` changes from `ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000` to your real app ID.
   Check it with:
   ```bash
   grep "id:" manifest.yml
   ```
5. Tell Claude "registered". Claude will then run `forge lint`, deploy to the **development** environment, and install the app on your demo site `one-atlas-uydc.atlassian.net`.

When Claude installs the app, Atlassian may ask you to **approve its permissions** ("scopes") in the browser. The app asks only for: app storage, reading Jira issues/projects, and reading Jira user info.

## Part 5: Let GitHub deploy the app for you (one time, about 5 minutes)

**Why:** Atlassian's firewall answers command-line requests from your home network with a captcha (HTTP 405), so `forge deploy` fails on your Mac. GitHub's servers are not blocked (tested: all Atlassian endpoints return 200 from GitHub). The repo has a **"Deploy (development)"** workflow that runs the deploy there. It only needs your Forge login, stored as two encrypted GitHub secrets.

1. **Create an Atlassian API token** (skip this if you already have one for the Forge CLI):
   1. Open https://id.atlassian.com/manage-profile/security/api-tokens.
   2. Click **Create API token**, name it `github-forge-deploy`, and click **Create**.
   3. Click **Copy**. Keep the tab open, because the token is shown only once.
2. **Store it in GitHub as secrets.** Pick one option.

   **Option A (browser):**
   1. Open https://github.com/wajeehamushtaq/IncidentBridge-AI/settings/secrets/actions.
   2. Click **New repository secret**. Name: `FORGE_EMAIL`. Secret: the email you log in to Atlassian with. Click **Add secret**.
   3. Click **New repository secret** again. Name: `FORGE_API_TOKEN`. Secret: paste the token. Click **Add secret**.

   **Option B (terminal):** in the project folder, run each command below and paste the value when it asks. It is not echoed or saved anywhere else.
   ```bash
   gh secret set FORGE_EMAIL
   gh secret set FORGE_API_TOKEN
   ```
3. **Check:** `gh secret list` should show both names. GitHub never shows the values.
4. Tell Claude "secrets added". Claude starts the workflow (`gh workflow run deploy-dev.yml`). It tests, lints, deploys to **development** and installs on `one-atlas-uydc.atlassian.net`.

**Safety notes:**
- The token acts as you. Never paste it into chat, code or commits. GitHub secrets are encrypted and hidden in logs.
- The workflow deploys only to the `development` environment, and only when it is started manually.
- You can revoke the token at any time from the same Atlassian page.

## Part 6: Open the app on your site

1. Go to `https://one-atlas-uydc.atlassian.net`.
2. **Admin page:** ⚙ **Settings → Apps → IncidentBridge AI** (in the left menu under "Apps").
   1. Click **Load NexaWork template**, then **Activate configuration**.
   2. Click **Seed demo incident history** (needed for Scenario 1).
   3. Click **Run storage self-test** and send Claude the results.
3. **Main app:** **Apps** menu (top bar) → **IncidentBridge AI**.

## Part 7: Turn on signed event ingestion (simulator), one time

**Why:** monitoring alerts and deployments reach IncidentBridge through a web address (a "web trigger"). Forge does not check who calls it, so every request must be signed with a shared secret (HMAC). Without the secret, the app refuses all events (it fails closed).

1. In the project folder, generate a random secret and store it **without ever printing it**:
   ```bash
   S=$(openssl rand -hex 32)
   printf '%s' "$S" | gh secret set INGEST_HMAC_SECRET
   printf 'INGEST_HMAC_SECRET=%s\n' "$S" > .env.simulator
   unset S
   ```
   - The first line generates the secret.
   - The second stores it in GitHub. The deploy workflow copies it into Forge as an encrypted variable.
   - The third keeps a local copy for running the simulator from your Mac. `.env*` files are git-ignored.
2. Tell Claude "ingestion secret added". Claude redeploys and gives you the ingestion URL.
3. Run a scenario from GitHub, which works even though your network blocks Atlassian hosts:
   1. Open https://github.com/wajeehamushtaq/IncidentBridge-AI/actions/workflows/simulate.yml.
   2. Click **Run workflow**, pick a scenario (start with **scenario2**), then click **Run workflow** again.
   3. After about a minute, open IncidentBridge → **Incidents**.

## Part 8: Jira tasks (Phase 4), one time

IncidentBridge creates **real Jira issues** for each responding team in the project named in the configuration (`jira.projectKey`, `NEX` in the NexaWork template).

1. **Create the Jira project** if you have not already:
   1. In Jira, go to **Projects → Create project → Software development → Kanban** (company-managed if offered).
   2. Name it `NexaWork Reliability` with key **`NEX`**.
   3. Make sure the project has an issue type called **Task**.
2. **Update the configuration** (admin page):
   1. Click **Load NexaWork template**. The template now includes response policies and the DevOps executor team.
   2. In the JSON, re-add any roles you gave yourself or your test users under `"roleAssignments"`, because the template starts with your admin role only.
   3. Click **Activate configuration**.
3. **Approve the new permission when Jira asks.** The app now needs `write:jira-work` to create issues. The CI deploy upgrades the installation, and Jira may show "Update available" or ask an admin to accept the new permission.

## Part 9: Upgrade to the December 2026 version (development site only)

**Why:** this version adds the recovery engine, the context graph, the new Rovo tools, demo scenarios B and C, demo reset and the Reliability impact tab. It also adds **two read-only Teamwork Graph scopes**, so the installation must be upgraded and an **organization admin must approve the new permissions**. Never use `-e production` here.

1. Open a terminal in the project folder and select Node 24:
   ```bash
   cd ~/Desktop/incidentbridge-ai && nvm use
   ```
   **Check:** `node -v` prints `v24.…`.
2. Install dependencies:
   ```bash
   npm ci && npm run frontend:install
   ```
   **Check:** both finish without `ERR!`.
3. Run every check (the same as CI):
   ```bash
   npm run verify
   ```
   **Check:** the last test summaries say `Tests  605 passed` (backend) and `Tests  28 passed` (UI), with no `error` lines. If something fails, stop and send Claude the output.
4. Build the frontend. A deploy uploads `static/frontend/build`, so this step is required:
   ```bash
   npm run frontend:build
   ```
5. Lint the manifest:
   ```bash
   forge lint
   ```
   **Expected:** `0 errors, 0 warnings, 1 approval` (MAJOR_VERSION_RULE, caused by the new scopes). This is expected.
6. Deploy to **development**:
   ```bash
   forge deploy -e development
   ```
   If asked to confirm a major version upgrade, answer **yes**.
   **Alternative:** push the branch, then run the GitHub workflow **Deploy (development)** with **install** ticked. Claude does not push without your approval.
7. Upgrade the installation and accept the new permissions:
   ```bash
   forge install -e development --site one-atlas-uydc.atlassian.net --product jira --upgrade
   ```
   **Check:** the scopes list includes `read:graph:pull-request:external` and `read:graph:deployment:external`. You must be an **organization admin** to approve them.
8. Load the new template (admin page **Apps → Manage apps → IncidentBridge AI**):
   1. Click **Load NexaWork template**. It now has 7 services, including Payment API and the external Payment Provider, plus recovery policies.
   2. In `services`, add your own accountId to `ownerAccountIds` of `payment-api` and `booking-api`, so you can confirm recovery as the service owner.
   3. Click **Activate configuration**, then re-add your roles in the **Roles** tab if needed.
9. Check the result:
   - **Apps → IncidentBridge AI** shows a **Reliability impact** tab.
   - **Admin → Demo scenarios** lists scenarios A–G, a **Simulated telemetry** section and **Reset demo…**.
   - An incident page shows **Incident context graph** (graph and list) and, after a mitigation, the **Recovery verification engine** section.
10. Send Claude:
    - the `forge deploy` and `forge install` result lines;
    - the "Atlassian Teamwork Graph" source status shown on an incident's context graph (expected `EMPTY` unless a development tool is connected);
    - whether Rovo shows the new tools (for example "Explain root cause hypotheses").

### Environment variables and secrets
| Name | Where | Required | Purpose |
|---|---|---|---|
| `INGEST_HMAC_SECRET` | Forge encrypted variable (`forge variables set --encrypt INGEST_HMAC_SECRET`; the deploy workflow sets it from the GitHub secret) | For signed ingestion | HMAC key of the ingestion web trigger. Without it, ingestion fails closed (503). In-app demo scenarios do not need it |
| `INGEST_HMAC_SECRET`, `INGEST_URL` | Local `.env.simulator` (git-ignored) | Only to run `scripts/simulate.mts` locally | Signing key and web trigger URL |
| `FORGE_EMAIL`, `FORGE_API_TOKEN` | GitHub repository secrets | Only for the GitHub deploy workflow | Forge CLI login in CI |
| `INGEST_HMAC_SECRET` | GitHub repository secret | For CI deploy and `simulate.yml` | Copied into Forge on deploy |

No other configuration is read from the environment. Everything else (services, teams, policies, recovery policies, roles, demo mode) is the versioned configuration on the admin page.

## What to send back to Claude

| Item | Example |
|---|---|
| Node check | `node -v` → `v24.x.x` |
| Forge check | `forge --version` → no warnings |
| Site URL | `https://nexawork-demo.atlassian.net` |
| Site type | Demo site (Option A) or free developer site (Option B) |
| Rovo Chat visible? | Yes / No |
| Jira project key | `NEX` |
| Extra users invited? | Yes / No |

## Good to know for later (submission)

- **The judges' installation link requires a production deploy.** Forge "sharing" (developer console → your app → **Distribution** → enable sharing → installation link) uses the app's **production** environment. Claude will ask for your explicit approval before running `forge deploy -e production` in Phase 8.
- **The demo video** must be under 5 minutes, **publicly visible on YouTube**, and free of third-party copyrighted music.
