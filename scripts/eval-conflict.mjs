// Phase 7 conflict-gate eval: npm run eval:conflict
// Embeds the persona's existing memories (eval/retrieval-set.json) and new candidates (eval/conflict-set.json)
// on local Ollama (free, no cap), then shows, for each similarity bar, how many update/noop candidates
// reach the LLM with their target among the neighbors, and how many add candidates cost a call anyway.
import { readFileSync } from 'node:fs';

process.env.BULLMQ_PREFIX = 'memora-script';
process.env.PROCESSING_CRON = 'off';
const { NestFactory } = await import('@nestjs/core');
const { AiService } = await import('@nestjs/ai');
const { AppModule } = await import('../dist/app.module.js');
const { toVector } = await import('../dist/memory/embedding.js');

const read = (f) => JSON.parse(readFileSync(new URL(`../eval/${f}`, import.meta.url), 'utf8'));
const existing = read('retrieval-set.json').memories;
const { candidates } = read('conflict-set.json');
const K = 3; // neighbors shown to the LLM per candidate

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
app.useLogger(['log', 'warn', 'error']);
const ai = app.get(AiService);
let mem, cand;
try {
  const embed = async (texts) => (await ai.embedMany({ label: 'eval-embedding', values: texts })).embeddings.map(toVector);
  mem = await embed(existing.map((m) => m.content));
  cand = await embed(candidates.map((c) => c.content));
} catch (error) {
  console.error(`${error.constructor.name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await app.close();
}
if (!mem) process.exit();

const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const pct = (x) => `${(100 * x).toFixed(0)}%`.padStart(5);
const rows = candidates.map((c, i) => {
  const ranked = mem.map((v, j) => ({ id: existing[j].id, sim: dot(cand[i], v) })).sort((a, b) => b.sim - a.sim);
  const rank = c.target ? ranked.findIndex((m) => m.id === c.target) : -1;
  return { c, ranked, nearest: ranked[0].sim, rank, targetSim: c.target ? ranked[rank].sim : NaN };
});
const must = rows.filter((r) => r.c.expect !== 'add');
const adds = rows.filter((r) => r.c.expect === 'add');

console.log(`\n${existing.length} existing memories · ${must.length} update/noop · ${adds.length} add · top ${K} neighbors`);
console.log('bar    update/noop reaching the LLM with target in top-3   add candidates costing a call   calls / 30');
for (let bar = 0.4; bar <= 0.801; bar += 0.05) {
  const reached = must.filter((r) => r.nearest >= bar && r.rank < K && r.targetSim >= bar).length;
  const wasted = adds.filter((r) => r.nearest >= bar).length;
  const calls = rows.filter((r) => r.nearest >= bar).length;
  console.log(`${bar.toFixed(2)}   ${pct(reached / must.length)} (${reached}/${must.length})                                ${String(wasted).padStart(2)}/${adds.length}                         ${calls}`);
}
console.log('\nper candidate: nearest · target (rank)');
for (const r of rows) {
  const t = r.c.target ? `${r.c.target} ${r.targetSim.toFixed(2)} #${r.rank + 1}` : `(${r.ranked[0].id})`;
  console.log(`  ${r.c.expect.padEnd(7)}${r.nearest.toFixed(2)}  ${t.padEnd(22)} ${r.c.content}`);
}

// --llm: the real conflict prompt on the gated candidates (same code as the batch: resolveConflicts,
// CONFLICT_BATCH per call). ~5 requests (more if an answer needs a repair), against the 50/day free cap.
if (process.argv.includes('--llm')) {
  const { resolveConflicts, CONFLICT_GATE, CONFLICT_BATCH } = await import('../dist/memory/conflict.js');
  const EPISODIC = new Set(['moved', 'marathon', 'trip']);
  const recorded = new Date('2026-12-01T10:00:00Z');
  const gated = rows
    .map((r, i) => ({
      r,
      i,
      neighbors: r.ranked
        .slice(0, K)
        .filter((n) => n.sim >= CONFLICT_GATE)
        .map((n) => ({
          id: n.id,
          type: EPISODIC.has(n.id) ? 'EPISODIC' : 'SEMANTIC',
          content: existing.find((m) => m.id === n.id).content,
          createdAt: recorded,
          similarity: n.sim,
        })),
    }))
    .filter((g) => g.neighbors.length > 0);
  const items = gated.map((g) => ({
    candidate: {
      type: g.r.c.type === 'episodic' ? 'EPISODIC' : 'SEMANTIC',
      content: g.r.c.content,
      importance: 3,
      prefKey: null,
      prefValue: null,
      messageIds: [],
    },
    neighbors: g.neighbors,
  }));

  const llmApp = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  llmApp.useLogger(['log', 'warn', 'error']);
  let result;
  try {
    result = await resolveConflicts(llmApp.get(AiService), items); // CONFLICT_BATCH per call, as in the batch
  } catch (error) {
    console.error(`${error.constructor.name}: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await llmApp.close();
  }
  if (result) {
    // Below the gate = add with no call, as in the batch.
    const got = rows.map(() => ({ action: 'add' }));
    gated.forEach((g, j) => (got[g.i] = result.decisions[j]));
    const correct = (r, d) => d.action === r.c.expect && (d.action === 'add' || d.targetId === r.c.target);
    console.log(`\n=== real model: ${items.length} gated candidates, ${Math.ceil(items.length / CONFLICT_BATCH)} calls · invalid (fell back to add): ${result.invalid} ===`);
    console.log('expected   correct   got add / update / noop');
    for (const e of ['update', 'noop', 'add']) {
      const rs = rows.map((r, i) => ({ r, d: got[i] })).filter(({ r }) => r.c.expect === e);
      const n = (a) => rs.filter(({ d }) => d.action === a).length;
      console.log(`  ${e.padEnd(9)}${pct(rs.filter(({ r, d }) => correct(r, d)).length / rs.length)} (${rs.filter(({ r, d }) => correct(r, d)).length}/${rs.length})   ${n('add')} / ${n('update')} / ${n('noop')}`);
    }
    console.log('wrong:');
    rows.forEach((r, i) => {
      const d = got[i];
      if (!correct(r, d)) console.log(`  expected ${r.c.expect}${r.c.target ? ' ' + r.c.target : ''} · got ${d.action}${d.targetId ? ' ' + d.targetId : ''}  ${r.c.content}`);
    });
    // The costly mistake: a real fact marked noop (lost) or superseding the wrong memory.
    const lost = rows.filter((r, i) => r.c.expect !== 'noop' && got[i].action === 'noop').length;
    const wrongSupersede = rows.filter((r, i) => got[i].action === 'update' && (r.c.expect !== 'update' || got[i].targetId !== r.c.target)).length;
    console.log(`facts lost (noop on update/add): ${lost} · wrong supersedes: ${wrongSupersede}`);
  }
}
