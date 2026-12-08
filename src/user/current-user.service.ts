import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Env } from '../config/env.js';

// The one place that answers "who owns this data?". Every owned query takes its
// userId from here, so multi-user support later replaces this service (with
// request-scoped auth) instead of touching every caller.
// ponytail: single configured user from env; swap for auth-derived identity when multi-user lands.
@Injectable()
export class CurrentUserService implements OnModuleInit {
  private readonly logger = new Logger(CurrentUserService.name);
  readonly id: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
  ) {
    this.id = config.get('MEMORA_USER_ID', { infer: true });
  }

  // Idempotent seed: guarantees the configured user exists before any request.
  async onModuleInit() {
    await this.prisma.user.upsert({ where: { id: this.id }, create: { id: this.id }, update: {} });
    this.logger.log(`Current user: ${this.id}`);
  }
}
