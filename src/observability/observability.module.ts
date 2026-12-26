import { Global, Module } from '@nestjs/common';
import { TracesService } from './traces.service.js';

// Global: the AI module's usage hooks and the code that catches failed calls (chat, batch, retrieval)
// all record into the same TracesService.
@Global()
@Module({
  providers: [TracesService],
  exports: [TracesService],
})
export class ObservabilityModule {}
