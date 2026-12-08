import {
  AiOutputError,
  type AiObjectCallOptions,
  type AiSchema,
  type AiService,
} from '@nestjs/ai';
import { NoObjectGeneratedError, type ModelMessage } from 'ai';

// `generateObject` with one repair attempt. LLM output is untrusted: it is always schema-validated.
// On a mismatch the model gets its own answer and the validation error back, and answers again
// (1 extra request). A truncated answer is not repaired: the same token limit would cut the retry.
export async function generateObjectWithRepair<S extends AiSchema>(
  ai: AiService,
  options: AiObjectCallOptions<S>,
) {
  try {
    return await ai.generateObject(options);
  } catch (error) {
    if (!(error instanceof AiOutputError) || isTruncated(error)) throw error;

    const { prompt, messages, ...rest } = options;
    const repair: ModelMessage[] = [
      ...(messages ?? [{ role: 'user', content: prompt ?? '' }]),
      { role: 'assistant', content: error.text },
      {
        role: 'user',
        content: `Your answer did not match the required JSON schema.\n${error.message}\nAnswer again with only JSON that matches the schema.`,
      },
    ];
    return ai.generateObject({ ...rest, messages: repair });
  }
}

function isTruncated(error: AiOutputError): boolean {
  return (
    NoObjectGeneratedError.isInstance(error.cause) &&
    error.cause.finishReason === 'length'
  );
}
