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
    // Option D (Phase 7): q1 = the new message, q2 = previous user message + new message.
    q1: await embed(set.conversations.map((c) => c.q)),
    q2: await embed(set.conversations.map((c) => `${c.prev}\n${c.q}`)),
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

// Option D (03-architecture §1.5): A = q1 alone (today), B = q2 alone (joined text), D = best of both per memory.
// Scored the way chat uses retrieval: threshold 0.40, then top 3.
{
  const K = 3;
  const MIN = 0.4;
  const mem = raw.memories.map(toVector);
  const sims = (v) => mem.map((mv) => dot(toVector(v), mv));
  const top = (s) =>
    s.map((sim, i) => ({ id: set.memories[i].id, sim })).filter((m) => m.sim >= MIN).sort((a, b) => b.sim - a.sim).slice(0, K);
  const methods = {
    A: (i) => top(sims(raw.q1[i])),
    B: (i) => top(sims(raw.q2[i])),
    D: (i) => {
      const a = sims(raw.q1[i]);
      const b = sims(raw.q2[i]);
      return top(a.map((x, j) => Math.max(x, b[j])));
    },
  };
  const score = (method, rows) => {
    const res = rows.map(({ c, i }) => ({ c, got: method(i) }));
    return {
      recall: avg(res.map(({ c, got }) => got.filter((m) => c.relevant.includes(m.id)).length / c.relevant.length)),
      noise: avg(res.map(({ c, got }) => got.filter((m) => !c.relevant.includes(m.id)).length)),
      misses: res.filter(({ c, got }) => c.relevant.some((id) => !got.some((m) => m.id === id))).map(({ c }) => c.q),
    };
  };
  const all = set.conversations.map((c, i) => ({ c, i }));
  console.log(`\n=== option D: ${set.conversations.length} conversational cases (threshold ${MIN}, top ${K}) ===`);
  console.log('kind       method  recall@3  irrelevant/query');
  for (const kind of ['followup', 'topic', 'all']) {
    const rows = kind === 'all' ? all : all.filter(({ c }) => c.kind === kind);
    for (const [name, m] of Object.entries(methods)) {
      const r = score(m, rows);
      console.log(`  ${kind.padEnd(9)}${name.padEnd(8)}${pct(r.recall)}     ${r.noise.toFixed(1).padStart(5)}`);
    }
  }
  console.log('misses (case → method):');
  for (const [name, m] of Object.entries(methods))
    for (const q of score(m, all).misses) console.log(`  ${name}  ${q}`);
  console.log('per case: relevant memory similarity  q1 | q2   (rank under D)');
  for (const { c, i } of all) {
    const a = sims(raw.q1[i]);
    const b = sims(raw.q2[i]);
    const d = methods.D(i);
    const cells = c.relevant.map((id) => {
      const j = set.memories.findIndex((m) => m.id === id);
      const rank = d.findIndex((m) => m.id === id);
      return `${id} ${a[j].toFixed(2)} | ${b[j].toFixed(2)} ${rank < 0 ? '✗' : '#' + (rank + 1)}`;
    });
    console.log(`  [${c.kind} ${c.lang}] ${c.q.padEnd(48)} ${cells.join(' · ')}`);
  }
}
