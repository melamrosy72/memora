import { execSync } from 'node:child_process';
import { testDatabaseUrl } from './test-database.js';

// Once per e2e run: create the test database if needed and apply every migration (idempotent).
export default function setup() {
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
