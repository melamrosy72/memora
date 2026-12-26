import { envSchema } from './env.js';

const DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
const MEMORA_USER_ID = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
const llm = {
  OPENROUTER_API_KEY: 'sk-or-test',
  LLM_MODEL: 'vendor/model:free',
};
const base = { DATABASE_URL, MEMORA_USER_ID, ...llm };

describe('envSchema', () => {
  it('applies defaults', () => {
    expect(envSchema.parse(base)).toEqual({
      PORT: 3000,
      HOST: '127.0.0.1',
      LOG_LEVEL: 'log',
      OLLAMA_URL: 'http://localhost:11434',
      REDIS_HOST: 'localhost',
      REDIS_PORT: 6379,
      BULLMQ_PREFIX: 'memora',
      PROCESSING_CRON: '0 3 * * *',
      ...base,
    });
  });

  it('rejects an unknown LOG_LEVEL', () => {
    expect(envSchema.safeParse({ ...base, LOG_LEVEL: 'debug' }).success).toBe(
      true,
    );
    expect(envSchema.safeParse({ ...base, LOG_LEVEL: 'info' }).success).toBe(
      false,
    );
  });

  it('accepts an IP or localhost as HOST and rejects anything else', () => {
    for (const HOST of ['0.0.0.0', '127.0.0.1', '::1', 'localhost']) {
      expect(envSchema.safeParse({ ...base, HOST }).success).toBe(true);
    }
    for (const HOST of ['', '127.0.0.1:3000', 'my host', '0.0.0.0 ']) {
      expect(envSchema.safeParse({ ...base, HOST }).success).toBe(false);
    }
  });

  it('coerces PORT from string', () => {
    expect(envSchema.parse({ ...base, PORT: '8080' }).PORT).toBe(8080);
  });

  it('rejects an invalid PORT', () => {
    expect(envSchema.safeParse({ ...base, PORT: 'abc' }).success).toBe(false);
    expect(envSchema.safeParse({ ...base, PORT: '70000' }).success).toBe(false);
  });

  it('requires a postgres DATABASE_URL', () => {
    expect(envSchema.safeParse({ MEMORA_USER_ID, ...llm }).success).toBe(false);
    expect(
      envSchema.safeParse({ ...base, DATABASE_URL: 'mysql://u:p@localhost/db' })
        .success,
    ).toBe(false);
    expect(
      envSchema.safeParse({ ...base, DATABASE_URL: 'not a url' }).success,
    ).toBe(false);
  });

  it('requires MEMORA_USER_ID to be a UUID', () => {
    expect(envSchema.safeParse({ DATABASE_URL, ...llm }).success).toBe(false);
    expect(envSchema.safeParse({ ...base, MEMORA_USER_ID: 'me' }).success).toBe(
      false,
    );
  });
});

describe('envSchema LLM settings', () => {
  it('requires OPENROUTER_API_KEY and LLM_MODEL', () => {
    expect(
      envSchema.safeParse({ ...base, OPENROUTER_API_KEY: '' }).success,
    ).toBe(false);
    expect(envSchema.safeParse({ ...base, LLM_MODEL: undefined }).success).toBe(
      false,
    );
  });
});
