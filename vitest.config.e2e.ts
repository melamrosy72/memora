import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './test/test-database.js';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    // One file at a time: every file boots its own app on the shared test DB, and each boot runs
    // startup recovery (STREAMING → INTERRUPTED), which would interrupt another file's live stream.
    // Production runs one instance (03-architecture §2.1); the suite must too.
    fileParallelism: false,
    // Own database (test/test-database.ts), own queue namespace (a running dev worker must not take test
    // jobs) and no daily schedule.
    env: { DATABASE_URL: testDatabaseUrl(), BULLMQ_PREFIX: 'memora-test', PROCESSING_CRON: 'off' },
  },
});
