import { ConsoleLogger, LOG_LEVELS } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

async function bootstrap() {
  // bufferLogs: hold boot logs until the configured logger is installed below.
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  const minLevel = config.get('LOG_LEVEL', { infer: true });
  app.useLogger(new ConsoleLogger({ logLevels: LOG_LEVELS.slice(LOG_LEVELS.indexOf(minLevel)) }));

  // Runs onModuleDestroy hooks (DB disconnect, later: aborting LLM streams) on SIGTERM/SIGINT.
  app.enableShutdownHooks();

  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();
