# ADR-0002: Forge Custom UI (React + Atlaskit) rather than UI Kit
- **Status:** Accepted
- **Context:** The spec requires Custom UI and the Atlassian Design System. The UI needs rich workspaces (tables, timelines, factor breakdowns) and Playwright tests outside Jira.
- **Decision:** Custom UI with React 18, Vite and `@atlaskit/*` components, served from `static/frontend/build`. The UI talks only through `@forge/bridge` `invoke` and `rovo`.
- **Consequences:**
  - Full layout control.
  - E2E runs locally against a mocked bridge.
  - The bundle size must be watched.
  - Each module loads in an iframe, which is slower than UI Kit.
  - The Content Security Policy forbids external scripts, so all assets are bundled.
