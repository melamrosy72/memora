// Hands-on playground for the LLM layer until Phase 3 adds chat endpoints.
// Each run spends 1 request (2 if a JSON answer needs repair) of the 50/day free cap.
//
//   npm run try -- "Explain idempotency in one sentence"     streamed text
//   npm run try:json -- "I moved from Acme to Globex"        structured output (facts)
// (`--json` is baked into the try:json script: PowerShell drops `--`, so npm would eat the flag.)
import { AiService } from '@nestjs/ai';
import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AppModule } from '../dist/app.module.js';
import { generateObjectWithRepair } from '../dist/llm/generate-object.js';

const args = process.argv.slice(2);
const json = args[0] === '--json';
const prompt = (json ? args.slice(1) : args).join(' ');
if (!prompt) {
  console.error('Usage: npm run try -- "<prompt>"  |  npm run try:json -- "<message>"');
  process.exit(1);
}

// Quiet boot, then show `log` level so the [Llm] usage line appears.
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
app.useLogger(['log', 'warn', 'error']);
const ai = app.get(AiService);
const started = Date.now();
const elapsed = () => `${Date.now() - started}ms`;

try {
  if (json) {
    // Toy version of the Phase 4 extraction schema.
    const schema = z.object({
      facts: z.array(
        z.object({
          text: z.string().describe('One self-contained fact about the user'),
          type: z.enum(['semantic', 'episodic', 'procedural']),
        }),
      ),
    });
    const { object, usage } = await generateObjectWithRepair(ai, {
      instructions: 'Extract facts about the user from their message.',
      prompt,
      label: 'try-json',
      schema,
      maxOutputTokens: 2000,
    });
    console.log(JSON.stringify(object, null, 2));
    console.log(`\n[${elapsed()}]`, usage);
  } else {
    const stream = ai.streamText({ prompt, label: 'try', maxOutputTokens: 2000 });
    process.stdout.write(`[thinking...]\n`);
    let first = true;
    for await (const part of stream.textStream) {
      if (first) process.stdout.write(`[first text after ${elapsed()}]\n`);
      first = false;
      process.stdout.write(part);
    }
    console.log(`\n\n[${elapsed()}] finish: ${await stream.finishReason}`, await stream.usage);
  }
} catch (error) {
  console.error(`[${elapsed()}] ${error.constructor.name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await app.close();
}
