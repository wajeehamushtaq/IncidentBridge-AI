# ADR-0006: HMAC-signed web trigger for external and simulated events
- **Status:** Accepted
- **Context:** The platform does not authenticate web triggers (P10). Real monitoring or CI integrations are out of MVP scope.
- **Decision:**
  - One `ingest` web trigger (`urlFormat: v2`).
  - HMAC-SHA256 over timestamp, nonce and raw body.
  - A ±300s window and a nonce replay store.
  - The secret is held in an encrypted Forge variable.
  - The labelled local simulator signs its requests.
- **Consequences:** Any real tool that can sign HMAC requests can integrate later. Secret rotation is manual.

## Addendum (2026-12-01): Runs on Atlassian trade-off
- Deploying the web trigger triggers `MAJOR_VERSION_RULE`: "major version upgrade … Change due to RoA trust signal loss". Accepting external ingress costs the app its **Runs on Atlassian** eligibility.
- **Decision (product owner, 2026-12-01):** keep the signed web trigger, because external monitoring and CI ingestion is a core product capability. The Codegeist rules do not require Runs on Atlassian. The deploy workflow passes `--approve MAJOR_VERSION_RULE`.
- **Alternative considered:** an in-app simulator panel with no web trigger. It keeps the badge but removes real external ingestion.
