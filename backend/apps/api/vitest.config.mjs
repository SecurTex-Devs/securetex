import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.spec.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // `json` (coverage-final.json) es la entrada de tools/ci/coverage/api-coverage.mjs.
      reporter: ['text', 'json-summary', 'json', 'html'],
    },
  },
});
