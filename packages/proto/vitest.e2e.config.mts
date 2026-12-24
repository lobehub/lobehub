import { defineConfig } from 'vitest/config';

// Started by `TestTypeScriptClient` in go/server, which runs the Go service and its database.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['e2e/**/*.e2e.ts'],
  },
});
