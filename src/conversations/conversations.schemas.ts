import { z } from 'zod';

// Body is optional: `POST /conversations` with no body creates an untitled conversation.
export const createConversationBody = z.object({ title: z.string().trim().min(1).max(200).optional() }).default({});
export type CreateConversationBody = z.infer<typeof createConversationBody>;

export const listConversationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  // `<updatedAt ISO>_<id>`, as the previous page's nextCursor gave it.
  cursor: z
    .string()
    .transform((s) => ({ updatedAt: s.slice(0, s.lastIndexOf('_')), id: s.slice(s.lastIndexOf('_') + 1) }))
    .pipe(z.object({ updatedAt: z.iso.datetime().pipe(z.coerce.date()), id: z.uuid() }))
    .optional(),
});
export type ListConversationsQuery = z.infer<typeof listConversationsQuery>;
