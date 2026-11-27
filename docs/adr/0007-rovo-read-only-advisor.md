# ADR-0007: Rovo agent as a read-only advisory layer
- **Status:** Accepted
- **Context:** No server-side agent invocation was found (P13). LLM output is non-deterministic. The governing principle is "AI recommends; humans authorize".
- **Decision:**
  - A `rovo:agent` with GET-only `rovo:action`s that reuse the application queries and the same authorization from `context.accountId`.
  - Every core feature is deterministic and works when Rovo is disabled.
  - Policy proposals come from deterministic learning rules, not from the agent.
- **Consequences:** Rovo cannot approve or change anything, even under prompt injection. The agent's value lies in explanation and summarisation, which is an acceptable trade-off.
