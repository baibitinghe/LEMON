// End-to-end smoke test: bibliography -> evidence-traceable graph -> four-arm
// plumbing test.
//
// What it proves:
//   1. the pipeline runs offline, end to end, with every gate passing;
//   2. the human-in-the-loop gate actually blocks when items are undecided;
//   3. a second run is idempotent;
//   4. every retained span is verbatim in its source chunk;
//   5. the validation harness builds, runs, scores and injects a record.
//
// Run: node test/smoke.mjs
// Keep artefacts: KEEP_DEMO=1 node test/smoke.mjs

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.mjs';
import { runPipeline } from '../src/orchestrator.mjs';
import { runHumanStage } from '../src/stages/human.mjs';
import { readJsonl, readJson, exists } from '../src/util.mjs';
import { bankReport } from '../src/validation/bank.mjs';
import { writeArms } from '../src/validation/arms.mjs';
import { runArms } from '../src/validation/run.mjs';
import { scoreAll } from '../src/validation/score.mjs';
import { runInjection } from '../src/validation/inject.mjs';
import { runNli } from '../src/validation/nli.mjs';
import { runCitationAudit } from '../src/validation/citation.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const CONFIG = path.join(PKG, 'configs', 'demo.json');
const OUT = path.join(PKG, '_demo_out');
const STAGING = path.join(PKG, '_demo_staging');

const D = (...p) => path.join(OUT, ...p);

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log(`  \x1b[32m✓\x1b[0m ${name}`); pass++; }
  catch (e) { console.error(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`); fail++; process.exitCode = 1; }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log(`  \x1b[32m✓\x1b[0m ${name}`); pass++; }
  catch (e) { console.error(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`); fail++; process.exitCode = 1; }
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.rmSync(STAGING, { recursive: true, force: true });
  const cfg = await loadConfig(CONFIG);

  console.log('\n\x1b[1m[1/4] full pipeline: bibliography -> graph\x1b[0m');
  const r1 = await runPipeline(cfg, {});

  console.log('\n\x1b[1massertions: pipeline and gates\x1b[0m');
  check('pipeline did not abort', () => assert.strictEqual(r1.aborted, null, `aborted=${r1.aborted}`));
  check('all gates passed', () => assert.strictEqual(
    r1.gateSummary.failed.length, 0,
    'failed: ' + r1.gateSummary.failed.map((f) => `${f.name}(${f.detail})`).join(', ')));
  check('change report written', () => assert.ok(r1.reportFile && exists(r1.reportFile)));
  check('all 13 stages ran', () => assert.strictEqual(r1.stageLog.length, 13, `ran ${r1.stageLog.length}`));

  console.log('\n\x1b[1massertions: acquisition (A1-A5)\x1b[0m');
  const records = readJsonl(D('A1_ingest', 'records.jsonl'));
  const ingest = readJson(D('A1_ingest', 'ingest_report.json'));
  const screening = readJson(D('A2_screen', 'screening_report.json'));
  const fetchRep = readJson(D('A3_fetch', 'fetch_report.json'));
  const recovery = readJson(D('A4_recovery', 'recovery_report.json'));
  const papers = readJsonl(D('A5_corpus', 'papers.jsonl'));
  const chunks = readJsonl(D('A5_corpus', 'chunks.jsonl'));

  check('A1 loaded 16 records from 17 rows', () => assert.strictEqual(records.length, 16));
  check('A1 recorded the input hash', () => assert.strictEqual(ingest.input_sha256.length, 64));
  check('A1 caught the in-batch duplicate', () => assert.ok(ingest.duplicate_within_batch >= 1));
  check('A2 excludes by reason and accounts for every row', () => {
    assert.strictEqual(screening.account_gap, 0);
    assert.ok(screening.rejected >= 1);
  });
  check('A3 routes failures to manual recovery', () => assert.ok(fetchRep.missing >= 1));
  check('A4 has no undecided item and no note-less abandonment', () => {
    assert.strictEqual(recovery.undecided, 0);
    assert.strictEqual(recovery.abandoned_without_note, 0);
  });
  check('A5 marks the evidence channel', () => assert.ok(papers.every((p) => ['fulltext', 'abstract'].includes(p.scope))));
  check('A5 produced chunks', () => assert.ok(chunks.length >= 10, `chunks=${chunks.length}`));

  console.log('\n\x1b[1massertions: construction (L1-L4)\x1b[0m');
  const routing = readJson(D('L1_routing', 'routing_report.json'));
  const raw = readJsonl(D('L2_extraction', 'triples_raw.jsonl'));
  const recRaw = readJsonl(D('L2_extraction', 'recommendations_raw.jsonl'));
  const kept = readJsonl(D('L3_validation', 'triples_validated.jsonl'));
  const rejected = readJsonl(D('L3_validation', 'triples_rejected.jsonl'));
  const recKept = readJsonl(D('L3_validation', 'recommendations_validated.jsonl'));
  const vrep = readJson(D('L3_validation', 'validation_report.json'));
  const nodes = readJsonl(D('L4_graph', 'nodes.jsonl'));
  const edges = readJsonl(D('L4_graph', 'edges.jsonl'));
  const evidence = readJsonl(D('L4_graph', 'evidence.jsonl'));
  const graph = readJson(D('L4_graph', 'graph_report.json'));

  check('L1 planned calls (relation and guideline)', () => {
    assert.ok(routing.total_calls >= 1);
    assert.ok(routing.guideline_calls >= 1);
  });
  check('L2 call ids are unique (no duplicated work)', () => {
    const ids = raw.map((r) => r.call_id);
    assert.strictEqual(new Set(ids).size, ids.length);
  });
  check('L2 returned assertions and recommendations', () => {
    assert.ok(raw.reduce((a, r) => a + (r.assertions || []).length, 0) >= 1);
    assert.ok(recRaw.reduce((a, r) => a + (r.recommendations || []).length, 0) >= 1);
  });
  check('L3 keeps + rejects = entered (no silent drop)', () => {
    assert.strictEqual(kept.length + rejected.length, vrep.relation.assertions_entered);
    assert.strictEqual(vrep.overall.account_gap, 0);
  });
  check('L3 every rejection carries a reason', () => assert.ok(rejected.every((r) => !!r.reason)));
  check('L3 retained spans are verbatim in their chunk', () => {
    const byChunk = new Map(chunks.map((c) => [c.chunk_id, c.text]));
    const bad = kept.filter((t) => !(byChunk.get(t.chunk_id) || '').includes(t.evidence_span));
    assert.strictEqual(bad.length, 0, `${bad.length} spans not located`);
  });
  check('L3 guideline records retained', () => assert.ok(recKept.length >= 1));
  check('L4 graph is non-empty', () => assert.ok(nodes.length > 0 && edges.length > 0 && evidence.length > 0));
  check('L4 every edge has evidence', () => assert.ok(edges.every((e) => e.evidence_count >= 1)));
  check('L4 M5 contributes evidence', () => assert.ok(graph.parts.M5 >= 1));
  check('L4 tier field is one of core/extended/candidate', () => {
    assert.ok(edges.every((e) => ['core', 'extended', 'candidate'].includes(e.tier)));
  });
  check('L4 evidence carries chunk locators', () => {
    assert.ok(evidence.every((e) => e.chunk_id && e.evidence_span));
  });

  console.log('\n\x1b[1m[2/4] the human gate has teeth\x1b[0m');
  await checkAsync('block policy throws on an empty decision ledger', async () => {
    let threw = false;
    try {
      await runHumanStage({
        id: 'probe', layer: 'A4', kind: 'human',
        fromLayer: 'A3', from: 'fetched.jsonl', pendingValue: 'missing',
        generateWorklist: false,
        ledger: 'ledger_that_does_not_exist.csv',
        onUndecided: 'block',
      }, { cfg, dryRun: false });
    } catch (e) {
      threw = /undecided/.test(e.message);
    }
    assert.ok(threw, 'block policy did not throw');
  });

  console.log('\n\x1b[1m[3/4] second run is idempotent\x1b[0m');
  const r2 = await runPipeline(cfg, {});
  const edges2 = readJsonl(D('L4_graph', 'edges.jsonl'));
  const evidence2 = readJsonl(D('L4_graph', 'evidence.jsonl'));
  const papers2 = readJsonl(D('A5_corpus', 'papers.jsonl'));

  check('second run did not abort', () => assert.strictEqual(r2.aborted, null));
  check('corpus not duplicated', () => assert.strictEqual(papers2.length, papers.length));
  check('edges unchanged', () => assert.strictEqual(edges2.length, edges.length));
  check('evidence unchanged', () => assert.strictEqual(evidence2.length, evidence.length));
  check('net graph change is zero', () => assert.strictEqual(r2.delta.nodes + r2.delta.edges + r2.delta.evidence, 0));

  console.log('\n\x1b[1m[3b] incremental run adds one paper\x1b[0m');
  const extra = path.join(PKG, '_demo_extra.jsonl');
  fs.writeFileSync(extra, JSON.stringify({
    doi: '10.5555/lemon.demo.extra',
    title: 'Computed tomography of lung adenocarcinoma with ground glass opacity: an incremental paper',
    year: '2024',
    journal: 'Test Journal',
    authors: 'Test A',
    abstract: 'Computed tomography shows lung adenocarcinoma with ground glass opacity in a new cohort.',
    doc_type: 'Article',
    language: 'English',
    keywords: 'lung adenocarcinoma; computed tomography; ground glass opacity',
    fulltext: '## Introduction\nComputed tomography is routinely used to evaluate lung adenocarcinoma, and ground glass opacity is a common finding that influences the decision to biopsy or resect the lesion in clinical practice.\n\n## Results\nIn this incremental cohort of 42 patients, computed tomography identified lung adenocarcinoma with ground glass opacity, and the radiomics signature was associated with egfr mutation. The association remained after adjustment for tumour size and was consistent across readers.',
  }) + '\n', 'utf8');
  const r3 = await runPipeline(cfg, { input: extra });
  const papers3 = readJsonl(D('A5_corpus', 'papers.jsonl'));
  check('incremental run did not abort', () => assert.strictEqual(r3.aborted, null));
  check('corpus grew by exactly one paper', () => assert.strictEqual(papers3.length, papers.length + 1));
  check('incremental extraction produced new evidence', () => assert.ok(r3.delta.evidence > 0, `delta=${r3.delta.evidence}`));
  fs.rmSync(extra, { force: true });

  console.log('\n\x1b[1m[4/4] validation harness\x1b[0m');
  const { report: bank } = bankReport(cfg);
  check('bank is structurally valid', () => assert.strictEqual(bank.ok, true, bank.errors.join('; ')));
  check('every item has five options and one correct', () => {
    assert.strictEqual(bank.options_ok, bank.n);
    assert.strictEqual(bank.one_correct, bank.n);
  });
  const { arms, report: armRep } = writeArms(cfg);
  check('four arms built for every item', () => assert.strictEqual(arms.length, bank.n));
  check('arms have non-empty A and K blocks', () => {
    assert.ok(arms.every((a) => a.prompts.A.length > 0 && a.prompts.K.length > 0));
  });
  check('length control is reported', () => assert.ok(armRep.E_K_diff_pct >= 0 && armRep.G_K_diff_pct >= 0));
  const runs = await runArms(cfg);
  check('mock run covers every item', () => assert.strictEqual(runs[0].n_items, bank.n));
  const { report: score } = scoreAll(cfg);
  check('mock produces no arm difference (plumbing only)', () => {
    const p = score.models[0].pairs['K-A'];
    assert.ok(p, 'missing K-A pair');
    assert.strictEqual(p.diff_pp, 0);
  });
  const { report: inj } = runInjection(cfg);
  check('constructed fabricated record is detected', () => {
    assert.strictEqual(inj.injected, 1);
    assert.strictEqual(inj.detected, 1);
  });
  check('true records raise no false alarm', () => assert.strictEqual(inj.false_alarms, 0));
  const nli = await runNli(cfg);
  check('NLI harness labels every pair', () => assert.strictEqual(nli.n_pairs, 6));
  check('NLI known-label controls are scored', () => assert.strictEqual(nli.controls.correct, nli.controls.n));
  const cite = await runCitationAudit(cfg, { online: false });
  check('citation audit extracts (offline) without failing', () => assert.strictEqual(cite.online, false));

  console.log(`\n\x1b[1mresult\x1b[0m  ${pass} passed${fail ? `, \x1b[31m${fail} failed\x1b[0m` : ''}`);
  console.log(`artefacts in ${path.relative(PKG, OUT)}\n`);
  if (!process.env.KEEP_DEMO) {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.rmSync(STAGING, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
