import { existsSync } from 'node:fs';

// E2E tests run against their own database on the same Postgres (`<dev db>_test`), never the dev one:
// test rows (users, conversations, LlmCall traces of fake models) must not mix with what you query by
// hand, and a test boot's startup recovery must not interrupt a reply streaming in your browser.
// Runtime env wins over .env in both @nestjs/config and process.loadEnvFile, so setting DATABASE_URL
// for the test workers is enough.
export function testDatabaseUrl(): string {
  if (existsSync('.env')) process.loadEnvFile();
  const dev = process.env['DATABASE_URL'];
  if (!dev) throw new Error('DATABASE_URL is not set (.env)');
  const url = new URL(dev);
  const name = url.pathname.slice(1);
  if (name.endsWith('_test')) return dev;
  url.pathname = `/${name}_test`;
  return url.toString();
}
