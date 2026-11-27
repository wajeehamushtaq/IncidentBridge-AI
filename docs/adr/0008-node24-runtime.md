# ADR-0008: Node.js 24 runtime and toolchain
- **Status:** Accepted
- **Context:** Forge supports `nodejs24.x`, `nodejs22.x` and `nodejs20.x`. The local default Node v26.5.0 is rejected by Forge CLI 16.
- **Decision:** Manifest `runtime.name: nodejs24.x`. Pin local development and CI to Node 24 LTS through `.nvmrc` and `engines`. TypeScript strict. npm.
- **Consequences:** Local and runtime versions match. Developers must run `nvm use`.
