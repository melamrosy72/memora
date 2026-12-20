import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { MemoryStatus, MemoryType } from '../generated/prisma/enums.js';
import { MemoriesService } from './memories.service.js';

const listQuery = z.object({
  type: z.enum(MemoryType).optional(),
  status: z.enum(MemoryStatus).optional(),
});

@Controller('memories')
export class MemoriesController {
  constructor(private readonly memories: MemoriesService) {}

  @Get()
  list(@Query({ schema: listQuery }) query: z.infer<typeof listQuery>) {
    return this.memories.list(query);
  }
}
