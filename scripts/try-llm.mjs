// Hands-on playground for the LLM layer.
// Each run spends 1 request (2 if a JSON answer needs repair) of the 50/day free cap.
//
//   npm run try -- "Explain idempotency in one sentence"     streamed text
//   npm run try:json -- "I moved from Acme to Globex"        memory extraction (one user message = m1)
// (`--json` is baked into the try:json script: PowerShell drops `--`, so npm would eat the flag.)
// Before AppModule loads: a script must not start a worker on the dev queue or touch its schedule.
process.env.BULLMQ_PREFIX = 'memora-script';
process.env.PROCESSING_CRON = 'off';
const { AiService } = await import('@nestjs/ai');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../dist/app.module.js');
const { extractMemories } = await import('../dist/memory/extraction.js');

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
    const message = { id: 'try', role: 'USER', content: prompt, createdAt: new Date() };
    const { output } = await extractMemories(ai, [], [message]);
    console.log(JSON.stringify(output, null, 2));
    console.log(`\n[${elapsed()}]`);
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
