import { LOG_LEVELS } from '@nestjs/common';
import { z } from 'zod';

// Single source of truth for environment variables. Validated once at boot by
// ConfigModule; the app refuses to start if anything is missing or malformed.
export const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // Owner of all data in the single-user MVP. Created on boot if missing.
  MEMORA_USER_ID: z.uuid(),
  // Minimum level printed; everything at or above it is logged.
  LOG_LEVEL: z.enum(LOG_LEVELS).default('log'),
});

export type Env = z.infer<typeof envSchema>;
