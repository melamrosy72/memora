import { AiModule } from '@nestjs/ai';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { envSchema } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { aiOptions } from './llm/ai-options.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { UserModule } from './user/user.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    AiModule.forRootAsync({ isGlobal: true, inject: [ConfigService], useFactory: aiOptions }),
    PrismaModule,
    UserModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
