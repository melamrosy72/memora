import { z } from 'zod';
import { MemoryStatus, MemoryType } from '../generated/prisma/enums.js';

export const listMemoriesQuery = z.object({
  type: z.enum(MemoryType).optional(),
  status: z.enum(MemoryStatus).optional(),
});
export type ListMemoriesQuery = z.infer<typeof listMemoriesQuery>;
