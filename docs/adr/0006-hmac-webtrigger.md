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
