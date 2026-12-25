import { Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { uuidParam } from '../common/schemas.js';
import { listMemoriesQuery, type ListMemoriesQuery } from './memories.schemas.js';
import { MemoriesService } from './memories.service.js';

@Controller('memories')
export class MemoriesController {
  constructor(private readonly memories: MemoriesService) {}

  @Get()
  list(@Query({ schema: listMemoriesQuery }) query: ListMemoriesQuery) {
    return this.memories.list(query);
  }

  @Get(':id')
  get(@Param('id', { schema: uuidParam }) id: string) {
    return this.memories.get(id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', { schema: uuidParam }) id: string) {
    return this.memories.remove(id);
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(@Param('id', { schema: uuidParam }) id: string) {
    return this.memories.restore(id);
  }
}
