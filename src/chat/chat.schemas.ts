import { z } from 'zod';

// 10 000 chars bounds one message (and its share of the history budget, see conversations/history.ts).
export const sendMessageBody = z.object({ content: z.string().trim().min(1).max(10_000) });
export type SendMessageBody = z.infer<typeof sendMessageBody>;
