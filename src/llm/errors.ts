import { AiModelError } from '@nestjs/ai';
import { APICallError } from 'ai';

// A 429 that outlived the retries: the per-minute limit is retried up to BACKGROUND_RETRY's maxDelay,
// so this is the daily cap (or a limit as long-lasting): every later call would fail the same way.
export function isRateLimited(error: unknown): boolean {
  return error instanceof AiModelError && APICallError.isInstance(error.cause) && error.cause.statusCode === 429;
}

// What logs and traces may say about an error: its class, plus the HTTP status for a provider error
// ("AiModelError(429)"). Never the message: it can carry model output (03-architecture §3).
export function errorName(error: unknown): string {
  if (error instanceof AiModelError && APICallError.isInstance(error.cause)) return `${error.name}(${error.cause.statusCode})`;
  return error instanceof Error ? error.name : 'unknown';
}
