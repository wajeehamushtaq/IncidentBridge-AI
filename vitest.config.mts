import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/index.ts',
        'scripts/**',
        'src/integrations/forge/**',
        'src/resolvers/**',
        'src/triggers/**',
      ],
      reporter: ['text', 'json-summary', 'html'],
      thresholds: {
        lines: 75,
        // Critical logic: >= 90% branch coverage (docs/testing/test-strategy.md)
        'src/platform/workflow/**': { branches: 90, lines: 90 },
        'src/platform/authorization/**': { branches: 90, lines: 90 },
        'src/platform/configuration/**': { branches: 90, lines: 90 },
        'src/platform/policy/**': { branches: 90, lines: 90 },
        'src/modules/risk/domain/**': { branches: 90, lines: 90 },
        'src/modules/release/domain/**': { branches: 90, lines: 90 },
        'src/modules/incident/domain/**': { branches: 90, lines: 90 },
        'src/platform/ingestion/**': { branches: 90, lines: 90 },
        'src/modules/orchestration/domain/**': { branches: 90, lines: 90 },
        'src/modules/mitigation/domain/**': { branches: 90, lines: 90 },
        'src/modules/recovery/domain/**': { branches: 90, lines: 90 },
        'src/modules/learning/domain/**': { branches: 90, lines: 90 },
        'src/platform/audit/chain.ts': { branches: 90, lines: 90 },
      },
    },
  },
});
