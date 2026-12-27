import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'raw-md',
      transform(_, id) {
        if (id.endsWith('.md')) return { code: 'export default ""', map: null };
      },
    },
  ],
  optimizeDeps: {
    exclude: ['crypto', 'util', 'tty'],
  },
  test: {
    alias: {
      '@/const': resolve(__dirname, '../const/src'),
      '@/utils/errorResponse': resolve(__dirname, '../../src/utils/errorResponse'),
      '@/utils/oidcAppSignIn': resolve(__dirname, '../../src/utils/oidcAppSignIn'),
      '@/utils': resolve(__dirname, '../utils/src'),
      '@/database': resolve(__dirname, '../database/src'),
      '@/libs/model-runtime': resolve(__dirname, '../model-runtime/src'),
      '@/types': resolve(__dirname, '../types/src'),
      '@/config': resolve(__dirname, '../app-config/src'),
      '@/envs': resolve(__dirname, '../env/src'),
      '@/libs/trpc': resolve(__dirname, '../trpc/src'),
      '@/locales': resolve(__dirname, '../locales/src'),
      '@/business/server/trustedClient/tokenIssuer': resolve(
        __dirname,
        '../../src/business/server/trustedClient/tokenIssuer',
      ),
      '@/business/server': resolve(__dirname, '../business-server/src'),
      '@/server/services': resolve(__dirname, '../../apps/server/src/services'),
      '@/server/modules': resolve(__dirname, '../../apps/server/src/modules'),
      '@/server/utils': resolve(__dirname, '../../apps/server/src/utils'),
      '@': resolve(__dirname, '../../src'),
    },
    coverage: {
      exclude: [
        'src/server/**',
        'src/repositories/dataImporter/deprecated/**',
        'src/types/**',
        'src/models/userMemory/sources/index.ts',
        'src/models/userMemory/sources/shared.ts',
        'src/models/ragEval/index.ts',
        'src/models/agentEval/index.ts',
        'src/repositories/userMemory/index.ts',
        'src/models/_template.ts',
        'src/models/__tests__/_test_template.ts',
        'src/models/web-server.ts',
        'src/core/web-server.ts',
        'src/core/db-adaptor.ts',
        'src/core/getTestDB.ts',
        'src/index.ts',
        'tests/**',
        'vitest.config*.mts',
      ],
      reporter: ['text', 'json'],
    },
    environment: 'happy-dom',
    exclude: [
      'node_modules/**/**',
      'src/server/**/**',
      'src/repositories/dataImporter/deprecated/**/**',
    ],
    server: {
      deps: {
        inline: ['vitest-canvas-mock'],
      },
    },
    // Migrates PGlite once per run so each DB test file restores a snapshot.
    globalSetup: './tests/pgliteSnapshot.globalSetup.ts',
    setupFiles: './tests/setup-db.ts',
  },
});
