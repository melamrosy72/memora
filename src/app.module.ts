import { AiModule } from '@nestjs/ai';
import { BullModule } from '@nestjs/bullmq';
import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ChatModule } from './chat/chat.module.js';
import { envSchema, type Env } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { ConversationsModule } from './conversations/conversations.module.js';
import { aiOptions } from './llm/ai-options.js';
import { MemoryModule } from './memory/memory.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { TracesService } from './observability/traces.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { UserModule } from './user/user.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    AiModule.forRootAsync({
      isGlobal: true,
      inject: [ConfigService, TracesService],
      useFactory: (config: ConfigService<Env, true>, traces: TracesService) => aiOptions(config, fetch, traces),
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: { host: config.get('REDIS_HOST'), port: config.get('REDIS_PORT') },
        prefix: config.get('BULLMQ_PREFIX'),
      }),
    }),
    PrismaModule,
    ObservabilityModule,
    UserModule,
    ConversationsModule,
    MemoryModule,
    ChatModule,
  ],
  controllers: [HealthController],
  // APP_PIPE (not useGlobalPipes in main.ts) so e2e tests that skip main.ts validate too.
  providers: [{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() }],
})
export class AppModule {}
