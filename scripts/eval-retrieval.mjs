// Phase 5 retrieval eval: npm run eval:retrieval
// 2 embedding calls to local Ollama (memories in one batch, queries in another; free, no cap). Ranks in
// memory with exact cosine, which is what pgvector returns at this size, and shows recall@k per language
// and where a similarity threshold would cut.
import { readFileSync } from 'node:fs';

// Before AppModule loads: a script must not start a worker on the dev queue or touch its schedule.
process.env.BULLMQ_PREFIX = 'memora-script';
process.env.PROCESSING_CRON = 'off';
const { NestFactory } = await import('@nestjs/core');
const { AiService } = await import('@nestjs/ai');
const { AppModule } = await import('../dist/app.module.js');
const { toVector } = await import('../dist/memory/embedding.js');

const set = JSON.parse(readFileSync(new URL('../eval/retrieval-set.json', import.meta.url), 'utf8'));
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
app.useLogger(['log', 'warn', 'error']); // shows the [Llm] usage lines
const ai = app.get(AiService);

let raw;
try {
  const embed = async (texts) => (await ai.embedMany({ label: 'eval-embedding', values: texts })).embeddings;
  raw = {
    memories: await embed(set.memories.map((m) => m.content)),
    queries: await embed(set.queries.map((q) => q.q)),
  };
} catch (error) {
  console.error(`${error.constructor.name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await app.close();
}
if (!raw) process.exit();

const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const variants = { 'bge-m3 (stored form)': toVector };
const pct = (x) => `${(100 * x).toFixed(0)}%`.padStart(5);
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);

console.log(`\nnative dims: ${raw.memories[0].length} · ${set.memories.length} memories · ${set.queries.length} queries`);

for (const [name, toVec] of Object.entries(variants)) {
  const mem = raw.memories.map(toVec);
  // Per query: memories ranked by cosine, closest first.
  const ranked = raw.queries.map(toVec).map((qv) =>
    mem.map((mv, i) => ({ id: set.memories[i].id, sim: dot(qv, mv) })).sort((a, b) => b.sim - a.sim),
  );
  const answerable = set.queries.map((q, i) => ({ q, r: ranked[i] })).filter(({ q }) => q.relevant.length);
  const recall = (k, rows = answerable) =>
    avg(rows.map(({ q, r }) => r.slice(0, k).filter((m) => q.relevant.includes(m.id)).length / q.relevant.length));

  console.log(`\n=== ${name} ===`);
  console.log('recall@k    k=1   k=3   k=5   k=8');
  for (const lang of ['all', 'en', 'ar', 'eg']) {
    const rows = lang === 'all' ? answerable : answerable.filter(({ q }) => q.lang === lang);
    console.log(`  ${lang.padEnd(8)}${[1, 3, 5, 8].map((k) => pct(recall(k, rows)) + ' ').join('')}(${rows.length} queries)`);
  }

  // Threshold sweep inside the top 5: relevant kept vs irrelevant let through.
  console.log('threshold   recall@5   irrelevant/query   no-answer queries with a hit');
  const none = set.queries.map((q, i) => ({ q, r: ranked[i] })).filter(({ q }) => !q.relevant.length);
  for (let t = 0.2; t <= 0.701; t += 0.05) {
    const kept = (r) => r.slice(0, 5).filter((m) => m.sim >= t);
    const rec = avg(answerable.map(({ q, r }) => kept(r).filter((m) => q.relevant.includes(m.id)).length / q.relevant.length));
    const noise = avg(set.queries.map((q, i) => kept(ranked[i]).filter((m) => !q.relevant.includes(m.id)).length));
    const falseHits = none.filter(({ r }) => kept(r).length).length;
    console.log(`  ${t.toFixed(2)}     ${pct(rec)}      ${noise.toFixed(1).padStart(5)}              ${falseHits}/${none.length}`);
  }

  console.log('misses at k=5 (rank of each relevant memory):');
  for (const { q, r } of answerable) {
    const missing = q.relevant.filter((id) => r.findIndex((m) => m.id === id) >= 5);
    if (missing.length)
      console.log(`  [${q.lang}] ${q.q}  → ${missing.map((id) => `${id} #${r.findIndex((m) => m.id === id) + 1}`).join(', ')}`);
  }
}
