import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Boots the real app against the dev DB (docker compose up -d --wait).
const boot = async () => {
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  await app.init();
  return app;
};

describe('CurrentUserService', () => {
  it('ensures the configured user exists on boot, idempotently', async () => {
    // Two boots in a row: the second must not fail on an existing user.
    await (await boot()).close();
    const app = await boot();

    const { id } = app.get(CurrentUserService);
    expect(await app.get(PrismaService).user.findUnique({ where: { id } })).not.toBeNull();

    await app.close();
  });
});
