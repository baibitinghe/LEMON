// Unit tests for the deterministic core.
//
// Run: node test/unit.mjs

import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeTerm, normalizeTitle, sentenceSpans, parseCsv, words,
} from '../src/util.mjs';
import { loadConfig } from '../src/config.mjs';
import { loadOntology, validateBundle, Gazetteer, indexContracts, routeChunk } from '../src/ontology.mjs';
import { mockExtraction } from '../src/llm/client.mjs';
import { betaCdf, betaQuantile } from '../src/stages/construction.mjs';
import { mcnemarExact, wilson } from '../src/validation/score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');

let pass = 0, fail = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
    pass++;
  } catch (e) {
    console.error(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`);
    fail++;
    process.exitCode = 1;
  }
}

console.log('\n\x1b[1munit: text and parsing\x1b[0m');
check('normalizeTerm folds punctuation and whitespace', () => {
  assert.strictEqual(normalizeTerm('  PET/CT,  Staging! '), 'pet/ct staging');
});
check('normalizeTitle drops punctuation but keeps letters', () => {
  assert.strictEqual(normalizeTitle('Lung cancer: a review (2020)'), 'lung cancer a review 2020');
});
check('sentenceSpans keeps exact offsets', () => {
  const t = 'One sentence. Two sentence! Three?';
  const s = sentenceSpans(t);
  assert.strictEqual(s.length, 3);
  for (const x of s) assert.strictEqual(t.slice(x.start, x.end), x.text);
});
check('parseCsv handles quotes, commas and newlines', () => {
  const rows = parseCsv('a,b\n"x,1","line\nbreak"\n');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].a, 'x,1');
  assert.strictEqual(rows[0].b, 'line\nbreak');
});
check('words keeps multi-word terms intact', () => {
  assert.deepStrictEqual(words('lung adenocarcinoma and CT'), ['lung', 'adenocarcinoma', 'and', 'ct']);
});

console.log('\n\x1b[1munit: ontology bundle\x1b[0m');
const cfg = await loadConfig(path.join(PKG, 'configs', 'demo.json'));
const bundle = loadOntology(cfg);
check('bundle validates', () => {
  const r = validateBundle(bundle);
  assert.strictEqual(r.ok, true, r.errors.slice(0, 3).join('; '));
});
check('bundle reports 18 entity types, 23 relations, 43 contracts', () => {
  const r = validateBundle(bundle);
  assert.strictEqual(r.counts.entity_types, 18);
  assert.strictEqual(r.counts.relations, 23);
  assert.strictEqual(r.counts.contracts, 43);
  assert.strictEqual(r.counts.gazetteer_terms, 3410);
});
check('contract index covers every relation', () => {
  const idx = indexContracts(bundle.contracts);
  const declared = bundle.ontology.relations.map((r) => (typeof r === 'string' ? r : r.id));
  const missing = declared.filter((r) => !idx.byRelation.has(r));
  assert.deepStrictEqual(missing, []);
});
check('routeChunk fires a modality contract on an imaging sentence', () => {
  const gaz = new Gazetteer(bundle.gazetteer, { nPapers: 11219, maxDfFrac: 1 });
  const hits = gaz.match(words('Computed tomography shows lung adenocarcinoma.'));
  assert.ok(hits.get('Imaging_modality')?.has('computed tomography'));
  assert.ok(hits.get('Disease')?.has('lung adenocarcinoma'));
  const fired = routeChunk(hits, indexContracts(bundle.contracts), gaz, { maxTerms: 12, maxContracts: 6 });
  assert.ok(fired.length > 0);
  assert.ok(fired.every((f) => f.contract.contract_id));
});

console.log('\n\x1b[1munit: mock contract behaviour\x1b[0m');
check('mock returns a verbatim span and both endpoints', () => {
  const passage = 'Computed tomography identifies lung adenocarcinoma in the upper lobe. The lesion was measured.';
  const prompt = `RELATION: has_imaging_modality
PASSAGE (section: Results)
"""
${passage}
"""
Candidate head entities present in the passage: "lung adenocarcinoma"
Candidate tail entities present in the passage: "computed tomography"
Return JSON only: {"assertions": []}`;
  const j = JSON.parse(mockExtraction({ user: prompt }));
  assert.strictEqual(j.assertions.length, 1);
  const a = j.assertions[0];
  assert.strictEqual(a.head, 'lung adenocarcinoma');
  assert.strictEqual(a.tail, 'computed tomography');
  assert.ok(passage.includes(a.evidence_span));
  assert.ok(['ASSERTED', 'DISCUSSED'].includes(a.judgement));
});

console.log('\n\x1b[1munit: statistics\x1b[0m');
check('Beta(2,1) CDF is x^2', () => {
  assert.ok(Math.abs(betaCdf(0.5, 2, 1) - 0.25) < 1e-9);
  assert.ok(Math.abs(betaCdf(0.9, 2, 1) - 0.81) < 1e-9);
});
check('Beta(1,1) quantile is the identity', () => {
  assert.ok(Math.abs(betaQuantile(0.3, 1, 1) - 0.3) < 1e-6);
});
check('Beta(2,1) median is sqrt(0.5)', () => {
  assert.ok(Math.abs(betaQuantile(0.5, 2, 1) - Math.sqrt(0.5)) < 1e-5);
});
check('McNemar exact matches the binomial tail (9 vs 0)', () => {
  assert.ok(Math.abs(mcnemarExact(9, 0) - 0.00390625) < 1e-9);
});
check('Wilson interval contains the point estimate', () => {
  const [lo, hi] = wilson(8, 10);
  assert.ok(lo < 0.8 && hi > 0.8);
  assert.ok(lo > 0.4 && hi < 0.99);
});

console.log(`\n\x1b[1mresult\x1b[0m  ${pass} passed${fail ? `, \x1b[31m${fail} failed\x1b[0m` : ''}\n`);
