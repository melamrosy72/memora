import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import type { PrismaService } from '../prisma/prisma.service.js';

const controllerWith = ($queryRaw: () => Promise<unknown>) =>
  new HealthController({ $queryRaw } as unknown as PrismaService);

describe('HealthController', () => {
  it('reports ok when the database answers', async () => {
    await expect(controllerWith(() => Promise.resolve([{ '?column?': 1 }])).check()).resolves.toEqual({
      status: 'ok',
      db: 'up',
    });
  });

  it('returns 503 when the database is unreachable', async () => {
    await expect(
      controllerWith(() => Promise.reject(new Error('ECONNREFUSED'))).check(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
