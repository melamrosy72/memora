import { Controller, Get, Query } from '@nestjs/common';
import { listMemoriesQuery, type ListMemoriesQuery } from './memories.schemas.js';
import { MemoriesService } from './memories.service.js';

@Controller('memories')
export class MemoriesController {
  constructor(private readonly memories: MemoriesService) {}

  @Get()
  list(@Query({ schema: listMemoriesQuery }) query: ListMemoriesQuery) {
    return this.memories.list(query);
  }
}
