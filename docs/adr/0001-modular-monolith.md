# ADR-0001: Modular monolith with DDD bounded contexts
- **Status:** Accepted (Phase 0)
- **Context:** One Forge app, a 26-day schedule, and Forge functions as the only compute. The master spec asks for DDD boundaries but no microservices.
- **Decision:**
  - A single Forge app and codebase.
  - Bounded contexts as folders under `src/modules`.
  - A pure-TS domain layer behind ports, with adapters in `src/integrations`.
  - Modules talk to each other only through application services or domain events, never by importing another module's internals. An ESLint `no-restricted-imports` rule enforces this.
- **Consequences:** Fast iteration, one deployment, and domain tests without any Forge dependency. The trade-off is discipline: the boundaries depend on the lint rules.
