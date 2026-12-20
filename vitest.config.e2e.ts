import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // One file at a time: every file boots its own app on the shared dev DB, and each boot runs
    // startup recovery (STREAMING → INTERRUPTED), which would interrupt another file's live stream.
    // Production runs one instance (03-architecture §2.1); the suite must too.
    fileParallelism: false,
    // Own queue namespace (a running dev worker must not take test jobs) and no daily schedule.
    env: { BULLMQ_PREFIX: 'memora-test', PROCESSING_CRON: 'off' },
  },
});
