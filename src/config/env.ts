import { LOG_LEVELS } from '@nestjs/common';
import { z } from 'zod';

// Single source of truth for environment variables. Validated once at boot by
// ConfigModule; the app refuses to start if anything is missing or malformed.
export const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Interface to listen on. Loopback by default: the API and chat UI have no login (single user), so
  // anyone who can reach the port can chat and read memories. Docker sets 0.0.0.0 inside the container.
  HOST: z.union([z.ipv4(), z.ipv6(), z.literal('localhost')]).default('127.0.0.1'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // Owner of all data in the single-user MVP. Created on boot if missing.
  MEMORA_USER_ID: z.uuid(),
  // Minimum level printed; everything at or above it is logged.
  LOG_LEVEL: z.enum(LOG_LEVELS).default('log'),
  // LLM gateway (ADR-006). Never logged.
  OPENROUTER_API_KEY: z.string().min(1),
  // OpenRouter model id. Must support `structured_outputs` (see ADR-006).
  LLM_MODEL: z.string().min(1),
  // Local Ollama serving the embedding model (ADR-008).
  OLLAMA_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:11434'),
  // BullMQ backend (compose.yaml).
  REDIS_HOST: z.string().min(1).default('localhost'),
  REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
  // Redis key prefix: e2e tests use their own, so a running dev worker never takes their jobs.
  BULLMQ_PREFIX: z.string().min(1).default('memora'),
  // Daily memory batch, cron in the machine's timezone. `off` removes the schedule.
  PROCESSING_CRON: z.string().min(1).default('0 3 * * *'),
});

export type Env = z.infer<typeof envSchema>;
