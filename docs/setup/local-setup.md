# Local setup

This guide takes you from a fresh clone to the app running on your own Atlassian site, with a local development loop.

It takes about 30 minutes the first time.

## 1. Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node.js | **24 LTS** (see `.nvmrc`) | `node -v` prints `v24.x.x` |
| npm | comes with Node 24 | `npm -v` |
| Forge CLI | 16.x | `forge --version` |
| Git | any recent version | `git --version` |

You also need an **Atlassian Cloud site** where you are an admin, with Jira. Two options:
- **Forge demo site (recommended):** run `forge site provision`. It includes Jira and Rovo, and lasts 90 days.
- **Free developer site:** create one at [go.atlassian.com/cloud-dev](https://go.atlassian.com/cloud-dev). Rovo chat may not be available on these sites.

**Node version:** Forge CLI 16 refuses to run on Node 26.5.0. With nvm:

```bash
nvm install 24
nvm use          # picks up .nvmrc
```

## 2. Install the Forge CLI and sign in

```bash
npm install -g @forge/cli
forge login
```

`forge login` asks for your Atlassian email and an **API token**. Create one at <https://id.atlassian.com/manage-profile/security/api-tokens>.

**Check:** `forge whoami` prints your account.

## 3. Clone and install dependencies

```bash
git clone <repository-url> incidentbridge-ai
cd incidentbridge-ai
nvm use
npm ci
npm run frontend:install
```

The backend and the Custom UI (`static/frontend`) have separate `package.json` files. That's why there are two install steps.

## 4. Run the checks

```bash
npm test                 # backend unit and integration tests (Vitest)
npm run frontend:test    # UI tests
npm run verify           # everything CI runs: typecheck, lint, coverage, UI typecheck, UI tests, UI build
```

**Check:** `npm run verify` exits with code 0, and both test summaries end with `passed`.

Other useful scripts:

| Script | What it does |
|---|---|
| `npm run test:watch` | Vitest in watch mode |
| `npm run test:coverage` | tests with coverage; fails below the thresholds for workflow, authorization, configuration and policy |
| `npm run typecheck` / `npm run lint` | backend only |
| `npm run format` | Prettier, applied to the whole repo |

Most of the logic lives in pure TypeScript under `src/modules/*/domain` and `src/platform`, and runs against in-memory adapters (`src/integrations/memory`). You can work on almost everything without deploying.

## 5. Register your own copy of the app

`manifest.yml` contains the original app's ID, which you can't deploy to. Register a new app ID for your copy:

```bash
forge register
```

Give it any name. This rewrites `app.id` in `manifest.yml`. Don't commit that change if you contribute back to this repository.

## 6. Build, deploy and install

```bash
npm run frontend:build                 # required: forge deploy uploads static/frontend/build
forge lint
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

- At install time, you're asked to approve the app's scopes, including two read-only Teamwork Graph scopes. Approving those needs an **organization admin**.
- After you change `manifest.yml` scopes later, run `forge install … --upgrade`.

**Check:** in Jira, **Apps** shows **IncidentBridge AI**.

## 7. First-time configuration on the site

1. Go to **Apps → Manage apps → IncidentBridge AI**.
2. On **Configuration**, click **Load NexaWork template**, then **Activate configuration**. This gives you 7 services, 8 teams, policies and recovery policies for a fictional company.
3. The template uses the Jira project key **NEX**. Create a Jira project with that key, or change `jira.projectKey` in the configuration to one of your own projects.
4. On **Roles**, give yourself **INCIDENT_COMMANDER** as well as ADMIN, and save.
   Loading the template resets roles to ADMIN only, so check this tab after every template load.
5. On **Demo scenarios**, click **Run scenario** on scenario A.
   **Check:** a P1 incident appears under **Apps → IncidentBridge AI → Incidents**.

To try approvals properly, you need more than one user. A P1 mitigation needs a Release Manager and an Incident Commander, who must be two different people, and neither can be the proposer. [judge-guide.md](../submission/judge-guide.md) walks through the full flow.

## 8. Local development loop

```bash
forge tunnel
```

The tunnel runs your local backend code against the app installed in the `development` environment. Backend changes take effect without a redeploy.

For UI changes, rebuild the frontend (`npm run frontend:build`). The Custom UI is served from the build folder. Changes to `manifest.yml` always need `forge deploy`.

Logs:

```bash
forge logs -e development --since 30m
```

## 9. Optional: send signed events with the simulator

The in-app demo scenarios need no setup. To send events from outside, the way a real monitoring or CI tool would, use `scripts/simulate.mts`. It signs each request with HMAC.

1. Set a webhook secret for the environment:
   ```bash
   forge variables set -e development --encrypt INGEST_HMAC_SECRET
   forge deploy -e development
   ```
   Without this variable, ingestion fails closed and returns `503`.
2. Get the web trigger URL:
   ```bash
   forge webtrigger create -e development
   ```
   Pick the installation and the `ingest` trigger.
3. Create a git-ignored `.env.simulator`:
   ```bash
   INGEST_URL=<web trigger URL>
   INGEST_HMAC_SECRET=<the same secret>
   ```
4. Send a scenario:
   ```bash
   node --env-file=.env.simulator scripts/simulate.mts scenario2
   node --env-file=.env.simulator scripts/simulate.mts help    # list all commands
   ```

The simulator's commands include deployments followed by alerts, migration and vendor-outage scenarios, recovery metric samples, QA results, and security checks for bad signatures and replays.

## 10. Environment variables

| Name | Where | Needed for |
|---|---|---|
| `INGEST_HMAC_SECRET` | Forge encrypted variable, per environment | signed ingestion through the web trigger |
| `INGEST_URL`, `INGEST_HMAC_SECRET` | local `.env.simulator` (git-ignored) | running `scripts/simulate.mts` |
| `FORGE_EMAIL`, `FORGE_API_TOKEN` | GitHub repository secrets | the GitHub Actions deploy workflow |

Everything else (services, teams, policies, recovery policies, roles, demo mode) is versioned configuration that you edit in the app's admin page, not environment variables.

Never commit secrets. `.env` and `.env.*` are already git-ignored.

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| `forge` says your Node version isn't supported | `nvm use` (Node 24) |
| The deployed UI shows old screens | You deployed without building. Run `npm run frontend:build`, then `forge deploy` |
| `forge deploy` says the app ID isn't yours | Run `forge register` (step 5) |
| No **Triage** button on an incident | Your account needs INCIDENT_COMMANDER on the **Roles** tab |
| Triage creates no Jira issues | The configured project key doesn't exist, or the project has no **Task** issue type |
| "A previous run of this scenario is still open" | **Demo scenarios → Reset demo… → Confirm reset** |
| Ingestion returns 503 | `INGEST_HMAC_SECRET` isn't set for that environment |
| No **Ask Reliability Commander** button | Rovo isn't enabled on the site. The button hides itself |
