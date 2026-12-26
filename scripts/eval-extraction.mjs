// Phase 7 extraction-quality eval: npm run eval:extraction
// Runs every case of eval/extraction-set.json through the real extraction prompt and validator (the batch's
// code), then grades what would be stored. Scoring D (2026-12-26): an expected fact is found when a stored
// memory means the same (bge-m3 cosine ≥ MATCH, local and free) AND contains every required word. Embeddings
// are blind to "not" / "considering", so the words catch a flipped meaning.
// Cost: 1 free-tier request per case (2 if the answer needs a repair).
import { readFileSync } from 'node:fs';

process.env.BULLMQ_PREFIX = 'memora-script';
process.env.PROCESSING_CRON = 'off';
const { NestFactory } = await import('@nestjs/core');
const { AiService } = await import('@nestjs/ai');
const { AppModule } = await import('../dist/app.module.js');
const { extractMemories } = await import('../dist/memory/extraction.js');
const { validateExtraction } = await import('../dist/memory/validate.js');
const { toVector } = await import('../dist/memory/embedding.js');

const MATCH = 0.8;
const { cases } = JSON.parse(readFileSync(new URL('../eval/extraction-set.json', import.meta.url), 'utf8'));
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const selected = only.length ? cases.filter((c) => only.includes(c.id)) : cases;

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
app.useLogger(['log', 'warn', 'error']);
const ai = app.get(AiService);
const results = [];
try {
  for (const c of selected) {
    const at = new Date(`${c.date ?? '2026-12-26'}T10:00:00Z`);
    const batch = c.messages.map((m, i) => ({ id: `${c.id}-m${i + 1}`, role: m.role === 'user' ? 'USER' : 'ASSISTANT', content: m.content, createdAt: at }));
    try {
      const { output, refs } = await extractMemories(ai, [], batch);
      results.push({ c, ...validateExtraction(output, refs) });
    } catch (error) {
      results.push({ c, error: `${error.constructor.name}: ${error.message.slice(0, 120)}` });
    }
  }
  // One embedding call for everything that needs comparing.
  const texts = [];
  const idx = (t) => (texts.includes(t) ? texts.indexOf(t) : texts.push(t) - 1);
  for (const r of results.filter((r) => !r.error)) {
    r.c.facts.forEach((f) => idx(f.text));
    (r.c.forbidden ?? []).forEach((t) => idx(t));
    r.memories.forEach((m) => idx(m.content));
  }
  const vectors = texts.length ? (await ai.embedMany({ label: 'eval-embedding', values: texts })).embeddings.map(toVector) : [];
  const sim = (a, b) => vectors[idx(a)].reduce((s, x, i) => s + x * vectors[idx(b)][i], 0);
  for (const r of results.filter((r) => !r.error)) r.sim = sim;
} finally {
  await app.close();
}

const has = (text, must = []) => must.every((re) => new RegExp(re, 'i').test(text));
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—').padStart(4);
const t = { facts: 0, found: 0, flipped: 0, typeOk: 0, prefCases: 0, prefOk: 0, forbidden: 0, extras: 0, stored: 0, rejected: 0, errors: 0 };

for (const r of results) {
  console.log(`\n[${r.c.id}] ${r.c.about}`);
  if (r.error) {
    t.errors++;
    console.log(`  ERROR ${r.error}`);
    continue;
  }
  const facts = r.memories.filter((m) => m.type !== 'PROCEDURAL');
  const prefs = r.memories.filter((m) => m.type === 'PROCEDURAL').map((m) => `${m.prefKey}=${m.prefValue}`).sort();
  const used = new Set();
  t.stored += facts.length;
  t.rejected += Object.values(r.rejected).reduce((s, n) => s + n, 0);

  for (const f of r.c.facts) {
    t.facts++;
    // Best meaning match not used by an earlier expected fact.
    const best = facts
      .map((m, i) => ({ m, i, s: r.sim(f.text, m.content) }))
      .filter((x) => !used.has(x.i))
      .sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= MATCH && has(best.m.content, f.must)) {
      used.add(best.i);
      t.found++;
      const typeOk = best.m.type === f.type.toUpperCase();
      if (typeOk) t.typeOk++;
      console.log(`  ✓ ${best.s.toFixed(2)} ${best.m.content}${typeOk ? '' : `   ✗ type ${best.m.type.toLowerCase()}, expected ${f.type}`}`);
    } else if (best && best.s >= MATCH) {
      used.add(best.i);
      t.flipped++;
      console.log(`  ✗ FLIPPED ${best.s.toFixed(2)} "${best.m.content}" lacks /${f.must.join('/ /')}/ (expected "${f.text}")`);
    } else {
      console.log(`  ✗ MISSING "${f.text}"${best ? ` (closest ${best.s.toFixed(2)}: "${best.m.content}")` : ''}`);
    }
  }
  for (const text of r.c.forbidden ?? []) {
    const hit = facts.find((m) => r.sim(text, m.content) >= MATCH);
    if (hit) {
      t.forbidden++;
      console.log(`  ✗ FORBIDDEN stored: "${hit.content}"`);
    }
  }
  facts.forEach((m, i) => {
    if (used.has(i) || (r.c.forbidden ?? []).some((x) => r.sim(x, m.content) >= MATCH)) return;
    t.extras++;
    console.log(`  + extra (${m.type.toLowerCase()}): "${m.content}"`);
  });
  const expected = r.c.preferences.map((p) => `${p.key}=${p.value}`).sort();
  t.prefCases++;
  const prefOk = JSON.stringify(prefs) === JSON.stringify(expected);
  if (prefOk) t.prefOk++;
  if (prefs.length || expected.length || !prefOk) console.log(`  ${prefOk ? '✓' : '✗'} preferences [${prefs.join(', ')}]${prefOk ? '' : ` expected [${expected.join(', ')}]`}`);
}

console.log(`\n=== extraction quality: ${results.length} cases (match: meaning ≥ ${MATCH} + required words) ===`);
console.log(`facts found        ${pct(t.found, t.facts)}  (${t.found}/${t.facts})`);
console.log(`flipped meaning    ${t.flipped}      ← matched by meaning, but a qualifier / negation / date is missing`);
console.log(`right type         ${pct(t.typeOk, t.found)}  (of the found)`);
console.log(`preferences exact  ${pct(t.prefOk, t.prefCases)}  (${t.prefOk}/${t.prefCases} cases)`);
console.log(`forbidden stored   ${t.forbidden}`);
console.log(`extras             ${t.extras} of ${t.stored} stored facts (read them above: some may be fine)`);
console.log(`validator rejects  ${t.rejected} · errors ${t.errors}`);
