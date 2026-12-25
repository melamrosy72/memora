import { z } from 'zod';

// Route params shared by every module: one definition, so all :id routes reject the same way (400).
export const uuidParam = z.uuid();
