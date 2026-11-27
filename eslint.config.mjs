// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

const forgeImports = {
  patterns: [
    {
      group: ['@forge/*'],
      message:
        'Domain and platform code must stay free of Forge APIs (ADR-0001). Use a port and an adapter in src/integrations/forge.',
    },
  ],
};

export default tseslint.config(
  { ignores: ['node_modules', 'coverage', 'static/**', 'dist', 'build'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // ADR-0001: pure domain / platform layers
    files: [
      'src/modules/*/domain/**/*.ts',
      'src/modules/*/application/**/*.ts',
      'src/platform/**/*.ts',
      'src/shared/**/*.ts',
      'src/contracts/**/*.ts',
    ],
    rules: { 'no-restricted-imports': ['error', forgeImports] },
  },
  {
    files: ['tests/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
