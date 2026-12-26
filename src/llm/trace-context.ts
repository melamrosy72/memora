import { AsyncLocalStorage } from 'node:async_hooks';

// Phase 8 step 2, option B (user, 2026-12-26): which message / conversation / batch run a model call
// belongs to travels in an AsyncLocalStorage context, like a request id in log correlation. Two entry
// points set it (a chat request, each conversation of a batch run); the global usage hooks read it.
// Proven for streamed calls in trace-context.spec.ts; if that ever fails, fall back to option A
// (pass the ids to each call explicitly).
export interface TraceContext {
  runId?: string;
  conversationId?: string;
  messageId?: string;
}

const storage = new AsyncLocalStorage<TraceContext>();

// Nested calls add to the outer context: a batch run sets runId, each conversation adds its id.
export function withTrace<T>(context: TraceContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...context }, fn);
}

export function currentTrace(): TraceContext {
  return storage.getStore() ?? {};
}
