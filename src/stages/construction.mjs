// Multiagent Knowledge Construction Layer (L1-L4).
//
// Phase 1 - Knowledge extraction
//   L1  routing: which contracts fire on which chunk, and what it will cost
//   L2  contract-driven extraction: one model call = one chunk x one contract
//
// Phase 2 - Knowledge validation
//   L3  schema validation, type-pair checks, verbatim evidence grounding,
//       assertion adjudication, duplicate/self-loop control, rejection ledger
//   L4  canonicalisation, aggregation, Beta-posterior confidence tiers,
//       conflict flags, and the two-layer evidence ledger
//
// L3 and L4 are deterministic. Only L2 calls a model at corpus scale.

import fs from 'node:fs';
import path from 'node:path';
import {
  ensureDir, readJson, writeJson, readJsonl, writeJsonl, appendJsonl,
  normalizeTerm, words, sentenceSpans,
} from '../util.mjs';
import {
  loadOntology, indexContracts, Gazetteer, routeChunk, fillTemplate,
} from '../ontology.mjs';

const dirOf = (cfg, layer) => cfg.layerDir(layer);
const ASSERT_VERB = /\b(assert|state[sd]?|show(?:s|ed)?|demonstrat\w*|report(?:s|ed)?|indicat\w+|confirm\w*|establish\w*|found|reveal\w*|prove[sd]?)\b/i;
const NEG = /\b(no|not|never|without|absent|negative|fail\w*|unlike|rather than)\b/i;
const CERTAINTY = new Set(['high', 'medium', 'low']);

/* ------------------------------------------------------------------ bundle */

function bundleFor(cfg) {
  const { ontology, contracts, gazetteer } = loadOntology(cfg);
  const cidx = indexContracts(contracts);
  return { ontology, contracts, gazetteer, cidx };
}

function papersOf(cfg) {
  return readJsonl(path.join(dirOf(cfg, 'A5'), 'papers.jsonl'));
}

/* ------------------------------------------------------------------ L1 */

export function buildPlan(cfg) {
  const { ontology, gazetteer, cidx } = bundleFor(cfg);
  const papers = papersOf(cfg);
  const chunks = readJsonl(path.join(dirOf(cfg, 'A5'), 'chunks.jsonl'));
  const guidelineChunks = readJsonl(path.join(dirOf(cfg, 'B4'), 'guideline_chunks.jsonl'));

  // Document frequency in the gazetteer is measured on the corpus the
  // gazetteer was built from, not on whatever subset is being processed now.
  const gazCorpus = cfg.extraction.gazetteerNPapers
    || ontology?.corpus?.total_papers
    || papers.length;
  const gaz = new Gazetteer(gazetteer, {
    nPapers: gazCorpus,
    maxDfFrac: cfg.extraction.maxTermDfFrac,
  });

  const relationCalls = [];
  const perContract = new Map();
  let routed = 0;

  for (const chunk of chunks) {
    const hits = gaz.match(words(chunk.text));
    if (!hits.size) continue;
    const fired = routeChunk(hits, cidx, gaz, {
      maxTerms: cfg.extraction.maxTermsPerSide,
      maxContracts: cfg.extraction.maxContractsPerChunk,
    });
    if (!fired.length) continue;
    routed++;
    for (const f of fired) {
      perContract.set(f.contract.contract_id, (perContract.get(f.contract.contract_id) || 0) + 1);
      relationCalls.push({
        mode: 'relation',
        call_id: `${chunk.chunk_id}||${f.contract.contract_id}`,
        chunk,
        contract: f.contract,
        headTerms: f.headTerms,
        tailTerms: f.tailTerms,
      });
    }
  }

  // M5 guideline calls: one per guideline chunk that contains at least one
  // disease and one therapeutic term.
  const guidelineCalls = [];
  for (const chunk of guidelineChunks) {
    const hits = gaz.match(words(chunk.text));
    const diseases = [...(hits.get('Disease') || [])];
    const treatments = [
      ...(hits.get('Therapeutic_agent') || []),
      ...(hits.get('Therapeutic_class') || []),
    ];
    if (!diseases.length || !treatments.length) continue;
    guidelineCalls.push({
      mode: 'guideline',
      call_id: `${chunk.chunk_id}||guideline`,
      chunk,
      diseaseTerms: diseases.slice(0, 20),
      treatmentTerms: treatments.slice(0, 20),
    });
  }

  return {
    relationCalls, guidelineCalls, routed, chunks: chunks.length,
    guidelineChunks: guidelineChunks.length, perContract, gazetteer: gaz,
  };
}

export async function l1_plan(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'L1');
  ensureDir(dir);
  const p = buildPlan(cfg);
  const calls = p.relationCalls.length + p.guidelineCalls.length;

  const estIn = p.relationCalls.reduce((a, c) => a + Math.ceil(c.chunk.text.length / 4) + 600, 0)
    + p.guidelineCalls.reduce((a, c) => a + Math.ceil(c.chunk.text.length / 4) + 600, 0);
  const estOut = p.relationCalls.length * 260 + p.guidelineCalls.length * 400;
  const cost = cfg.llm.priceInPer1k || cfg.llm.priceOutPer1k
    ? (estIn / 1000) * cfg.llm.priceInPer1k + (estOut / 1000) * cfg.llm.priceOutPer1k
    : null;

  const report = {
    generated_at: new Date().toISOString(),
    chunks: p.chunks,
    chunks_routed: p.routed,
    route_rate: p.chunks ? +(p.routed / p.chunks).toFixed(4) : 0,
    relation_calls: p.relationCalls.length,
    guideline_calls: p.guidelineCalls.length,
    total_calls: calls,
    calls_per_routed_chunk: p.routed ? +(p.relationCalls.length / p.routed).toFixed(2) : 0,
    per_contract: Object.fromEntries([...p.perContract].sort((a, b) => b[1] - a[1])),
    estimated_tokens_in: estIn,
    estimated_tokens_out: estOut,
    estimated_cost: cost === null ? null : +cost.toFixed(4),
    cost_currency: cost === null ? null : 'configured-price-units',
  };
  writeJson(path.join(dir, 'routing_report.json'), report);

  const top = [...p.perContract].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([k, v]) => `${k}=${v}`).join(', ');
  return {
    metrics: {
      chunks: p.chunks, chunks_routed: p.routed, total_calls: calls,
      relation_calls: p.relationCalls.length, guideline_calls: p.guidelineCalls.length,
      route_rate: report.route_rate,
    },
    note: `${p.routed}/${p.chunks} chunks routed -> ${calls} calls (${p.relationCalls.length} relation, ${p.guidelineCalls.length} guideline)`
      + (top ? `; top: ${top}` : '') + (cost !== null ? `; est. cost ${cost.toFixed(2)}` : ''),
  };
}

/* ------------------------------------------------------------------ L2 */

function parseJson(text) {
  let s = String(text || '').trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const i = s.indexOf('{'), j = s.lastIndexOf('}');
  if (i >= 0 && j > i) {
    try { return JSON.parse(s.slice(i, j + 1)); } catch { /* fall through */ }
  }
  return null;
}

const SYSTEM = [
  'You are an evidence extractor for a medical knowledge graph.',
  'Follow the contract exactly. Return JSON only: no prose, no Markdown fence.',
  'Every assertion needs an evidence_span copied verbatim from the passage.',
].join(' ');

function loadGuidelinePrompt(cfg) {
  const p = path.join(cfg.paths.assetsDir, 'prompts', 'guideline_recommendation.md');
  if (!fs.existsSync(p)) throw new Error(`guideline prompt not found: ${p}`);
  return fs.readFileSync(p, 'utf8');
}

function buildGuidelinePrompt(tpl, call, maxTextChars) {
  return tpl
    .replaceAll('{section}', call.chunk.section || 'Body')
    .replaceAll('{text}', String(call.chunk.text || '').slice(0, maxTextChars))
    .replaceAll('{disease_terms}', call.diseaseTerms.map((x) => `"${x}"`).join(', ') || '(none)')
    .replaceAll('{treatment_terms}', call.treatmentTerms.map((x) => `"${x}"`).join(', ') || '(none)');
}

export async function l2_extract(stage, ctx) {
  const { cfg, client } = ctx;
  if (!ctx.dryRun && !client.credentialsReady()) {
    throw new Error(`model credentials not ready: ${client.credentialHint()}`);
  }
  const dir = dirOf(cfg, 'L2');
  ensureDir(dir);
  const rawFile = path.join(dir, 'triples_raw.jsonl');
  const recFile = path.join(dir, 'recommendations_raw.jsonl');

  const plan = buildPlan(cfg);
  const done = new Set();
  for (const r of readJsonl(rawFile)) done.add(r.call_id);
  for (const r of readJsonl(recFile)) done.add(r.call_id);

  const queue = [...plan.relationCalls, ...plan.guidelineCalls]
    .filter((c) => !done.has(c.call_id));
  const maxCalls = cfg.extraction.maxCalls || 0;
  const work = maxCalls ? queue.slice(0, maxCalls) : queue;

  if (!work.length) {
    return {
      metrics: {
        calls: 0, assertions: 0, recommendations: 0, errors: 0,
        already_done: done.size, queued: queue.length,
      },
      note: `nothing to extract (${done.size} calls already done)`,
    };
  }

  const tpl = loadGuidelinePrompt(cfg);
  let written = 0, assertions = 0, recommendations = 0, errors = 0;
  let writeChain = Promise.resolve();

  const requests = work.map((call) => ({
    system: SYSTEM,
    user: call.mode === 'guideline'
      ? buildGuidelinePrompt(tpl, call, cfg.extraction.maxTextChars)
      : fillTemplate(call.contract, call.chunk, call.headTerms, call.tailTerms, cfg.extraction.maxTextChars),
    stage: stage.id,
    meta: { call_id: call.call_id, chunk_id: call.chunk.chunk_id, mode: call.mode },
  }));

  const responses = await client.completeMany(requests, { concurrency: cfg.llm.concurrency });

  for (let i = 0; i < work.length; i++) {
    const call = work[i];
    const text = responses[i];
    const parsed = parseJson(text);
    if (!parsed) errors++;
    const rawExcerpt = parsed ? undefined : String(text || '').slice(0, 300);

    if (call.mode === 'guideline') {
      const recs = Array.isArray(parsed?.recommendations) ? parsed.recommendations : [];
      recommendations += recs.length;
      writeChain = writeChain.then(() => appendJsonl(recFile, {
        call_id: call.call_id,
        chunk_id: call.chunk.chunk_id,
        pid: call.chunk.pid,
        module: 'M5',
        section: call.chunk.section,
        scope: call.chunk.scope,
        direction: 'guideline',
        error: parsed ? null : 'json_parse_failed',
        raw_excerpt: rawExcerpt,
        recommendations: recs.map((r) => ({
          disease: String(r.disease || '').trim(),
          treatment: String(r.treatment || '').trim(),
          line: r.line ?? null,
          stage: r.stage ?? null,
          histology: r.histology ?? null,
          marker: r.marker ?? null,
          strength: r.strength ?? null,
          direction: r.direction ?? 'unlabelled',
          evidence_span: String(r.evidence_span || ''),
          rationale: String(r.rationale || ''),
          certainty: CERTAINTY.has(String(r.certainty)) ? r.certainty : 'medium',
        })),
      }));
    } else {
      const arr = Array.isArray(parsed?.assertions) ? parsed.assertions : [];
      assertions += arr.length;
      const c = call.contract;
      writeChain = writeChain.then(() => appendJsonl(rawFile, {
        call_id: call.call_id,
        chunk_id: call.chunk.chunk_id,
        pid: call.chunk.pid,
        module: call.chunk.module,
        section: call.chunk.section,
        evidence_scope: call.chunk.scope,
        contract_id: c.contract_id,
        relation: c.relation,
        direction: c.direction,
        head_types: c.head_types,
        tail_types: c.tail_types,
        error: parsed ? null : 'json_parse_failed',
        raw_excerpt: rawExcerpt,
        assertions: arr.map((a) => ({
          head: String(a.head || '').trim(),
          tail: String(a.tail || '').trim(),
          judgement: String(a.judgement || '').toUpperCase(),
          evidence_span: String(a.evidence_span || ''),
          rationale: String(a.rationale || ''),
          certainty: CERTAINTY.has(String(a.certainty)) ? a.certainty : 'medium',
          context_stage: a.context_stage ?? null,
          context_histology: a.context_histology ?? null,
          context_population: a.context_population ?? null,
          effect_direction: a.effect_direction ?? null,
          effect_size: a.effect_size ?? null,
          effect_ci: a.effect_ci ?? null,
          effect_n: a.effect_n ?? null,
        })),
      }));
    }
    written++;
  }

  await writeChain;

  writeJson(path.join(dir, 'extraction_report.json'), {
    generated_at: new Date().toISOString(),
    calls_written: written,
    assertions,
    recommendations,
    parse_errors: errors,
    already_done: done.size,
    queued_before: queue.length,
    remaining: queue.length - work.length,
    relation_calls: work.filter((w) => w.mode === 'relation').length,
    guideline_calls: work.filter((w) => w.mode === 'guideline').length,
  });

  return {
    metrics: {
      calls: written, assertions, recommendations, errors,
      already_done: done.size, queued: queue.length,
      relation_calls: work.filter((w) => w.mode === 'relation').length,
      guideline_calls: work.filter((w) => w.mode === 'guideline').length,
      remaining: queue.length - work.length,
    },
    note: `${written} calls -> ${assertions} assertions, ${recommendations} recommendations`
      + (errors ? `; ${errors} parse error(s)` : '')
      + (queue.length > work.length ? `; ${queue.length - work.length} calls left for the next run` : ''),
  };
}

/* ------------------------------------------------------------------ L3 */

function mentions(entity, spanNorm) {
  if (!entity) return false;
  if (spanNorm.includes(entity)) return true;
  const head = entity.split(' ').pop();
  return head.length >= 5 && spanNorm.includes(head);
}

export async function l3_validate(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'L3');
  ensureDir(dir);

  const bundle = bundleFor(cfg);
  const papers = papersOf(cfg);
  const gaz = new Gazetteer(bundle.gazetteer, { nPapers: papers.length, maxDfFrac: 1 });
  const paperById = new Map(papers.map((p) => [p.pid, p]));
  const chunks = readJsonl(path.join(dirOf(cfg, 'A5'), 'chunks.jsonl'));
  const byChunk = new Map(chunks.map((c) => [c.chunk_id, c.text]));

  /* ---- relation assertions ---- */
  const raw = readJsonl(path.join(dirOf(cfg, 'L2'), 'triples_raw.jsonl'));
  const kept = [];
  const rejected = [];
  const reasons = {};
  const seen = new Set();
  let calls = 0, assertionsEntered = 0, callErrors = 0;

  for (const call of raw) {
    calls++;
    if (call.error) {
      callErrors++;
      reasons.call_failed = (reasons.call_failed || 0) + 1;
      rejected.push({
        call_id: call.call_id, chunk_id: call.chunk_id, pid: call.pid,
        reason: 'call_failed', detail: call.error,
      });
      continue;
    }
    const src = byChunk.get(call.chunk_id) || '';
    const srcNorm = normalizeTerm(src);

    for (const a of call.assertions || []) {
      assertionsEntered++;
      const headCanon = gaz.canonicalOf(a.head);
      const tailCanon = gaz.canonicalOf(a.tail);
      const rec = {
        head: headCanon || a.head,
        tail: tailCanon || a.tail,
        head_raw: a.head,
        tail_raw: a.tail,
        head_type: gaz.typeOf(a.head),
        tail_type: gaz.typeOf(a.tail),
        relation: call.relation,
        direction: call.direction,
        contract_id: call.contract_id,
        judgement: a.judgement,
        certainty: a.certainty,
        evidence_span: a.evidence_span,
        rationale: a.rationale,
        context_stage: a.context_stage,
        context_histology: a.context_histology,
        context_population: a.context_population,
        effect_direction: a.effect_direction,
        effect_size: a.effect_size,
        effect_ci: a.effect_ci,
        effect_n: a.effect_n,
        chunk_id: call.chunk_id,
        pid: call.pid,
        module: call.module,
        section: call.section,
        evidence_scope: call.evidence_scope,
      };

      let why = null;
      const declaredH = new Set(call.head_types || []);
      const declaredT = new Set(call.tail_types || []);
      if (!rec.head || !rec.tail) why = 'endpoint_missing';
      else if (!headCanon || !tailCanon) why = 'type_pair_illegal';
      else if (!declaredH.has(rec.head_type) || !declaredT.has(rec.tail_type)) why = 'type_pair_illegal';
      else if (rec.head === rec.tail) why = 'head_tail_equal';
      else if (!rec.evidence_span.trim()) why = 'evidence_missing';
      else if (!src.includes(rec.evidence_span)) why = 'evidence_not_located';
      else if (!mentions(rec.head, srcNorm) || !mentions(rec.tail, srcNorm)) why = 'evidence_not_about_entities';
      else if (!['ASSERTED', 'DISCUSSED'].includes(rec.judgement)) why = 'judgement_invalid';
      else if (rec.judgement === 'DISCUSSED' && ASSERT_VERB.test(rec.rationale)) why = 'judgement_inconsistent';
      else {
        const key = `${rec.head}|${rec.relation}|${rec.tail}|${rec.chunk_id}`;
        if (seen.has(key)) why = 'duplicate';
        else seen.add(key);
      }

      if (why) {
        reasons[why] = (reasons[why] || 0) + 1;
        rejected.push({ ...rec, reason: why });
      } else {
        rec.negated_evidence = NEG.test(rec.evidence_span);
        kept.push(rec);
      }
    }
  }

  /* ---- guideline recommendations ---- */
  const rawRecs = readJsonl(path.join(dirOf(cfg, 'L2'), 'recommendations_raw.jsonl'));
  const recKept = [];
  const recRejected = [];
  const recReasons = {};
  const recSeen = new Set();
  let recEntered = 0;

  for (const call of rawRecs) {
    if (call.error) {
      recReasons.call_failed = (recReasons.call_failed || 0) + 1;
      recRejected.push({ call_id: call.call_id, reason: 'call_failed', detail: call.error });
      continue;
    }
    const src = byChunk.get(call.chunk_id) || '';
    for (const r of call.recommendations || []) {
      recEntered++;
      const disease = gaz.canonicalOf(r.disease);
      const treatment = gaz.canonicalOf(r.treatment);
      const rec = {
        disease: disease || r.disease,
        treatment: treatment || r.treatment,
        disease_type: gaz.typeOf(r.disease),
        treatment_type: gaz.typeOf(r.treatment),
        line: r.line,
        stage: r.stage,
        histology: r.histology,
        marker: r.marker,
        strength: r.strength,
        direction: r.direction || 'unlabelled',
        evidence_span: r.evidence_span,
        rationale: r.rationale,
        certainty: r.certainty,
        chunk_id: call.chunk_id,
        pid: call.pid,
        module: 'M5',
        section: call.section,
        evidence_scope: call.scope,
      };
      let why = null;
      if (!rec.disease || !rec.treatment) why = 'missing_fields';
      else if (!disease || !treatment) why = 'type_pair_illegal';
      else if (!rec.evidence_span.trim()) why = 'evidence_missing';
      else if (!src.includes(rec.evidence_span)) why = 'evidence_not_located';
      else if (!['strong', 'conditional', 'against', 'unlabelled'].includes(rec.direction)) why = 'direction_invalid';
      else {
        const key = `${rec.disease}|${rec.treatment}|${rec.line}|${rec.stage}|${rec.histology}|${rec.marker}|${rec.chunk_id}`;
        if (recSeen.has(key)) why = 'duplicate';
        else recSeen.add(key);
      }
      if (why) {
        recReasons[why] = (recReasons[why] || 0) + 1;
        recRejected.push({ ...rec, reason: why });
      } else {
        recKept.push(rec);
      }
    }
  }

  const recCallErrors = rawRecs.filter((x) => x.error).length;
  const rejectedAll = rejected.length + recRejected.length;
  const enteredAll = assertionsEntered + recEntered;
  const assertionRejections = rejected.length - callErrors;
  const recAssertionRejections = recRejected.length - recCallErrors;
  const report = {
    generated_at: new Date().toISOString(),
    relation: {
      calls,
      call_errors: callErrors,
      assertions_entered: assertionsEntered,
      kept: kept.length,
      rejected: rejected.length,
      account_gap: assertionsEntered - kept.length - assertionRejections,
      reject_rate: assertionsEntered ? +(assertionRejections / assertionsEntered).toFixed(4) : 0,
      reject_reasons: reasons,
      asserted: kept.filter((x) => x.judgement === 'ASSERTED').length,
      discussed: kept.filter((x) => x.judgement === 'DISCUSSED').length,
      distinct_edges: new Set(kept.map((x) => `${x.head}|${x.relation}|${x.tail}`)).size,
      by_relation: countBy(kept, 'relation'),
      by_module: countBy(kept, 'module'),
      negated_spans: kept.filter((x) => x.negated_evidence).length,
    },
    guideline: {
      calls: rawRecs.length,
      call_errors: recCallErrors,
      recommendations_entered: recEntered,
      kept: recKept.length,
      rejected: recRejected.length,
      account_gap: recEntered - recKept.length - recAssertionRejections,
      reject_reasons: recReasons,
      against: recKept.filter((x) => x.direction === 'against').length,
      by_direction: countBy(recKept, 'direction'),
    },
    overall: {
      entered: enteredAll,
      kept: kept.length + recKept.length,
      rejected: rejectedAll,
      call_errors: callErrors + recCallErrors,
      account_gap: enteredAll - kept.length - recKept.length - (assertionRejections + recAssertionRejections),
    },
  };

  writeJsonl(path.join(dir, 'triples_validated.jsonl'), kept);
  writeJsonl(path.join(dir, 'triples_rejected.jsonl'), rejected);
  writeJsonl(path.join(dir, 'recommendations_validated.jsonl'), recKept);
  writeJsonl(path.join(dir, 'recommendations_rejected.jsonl'), recRejected);
  writeJson(path.join(dir, 'validation_report.json'), report);

  return {
    metrics: {
      entered: assertionsEntered, kept: kept.length, rejected: rejected.length,
      account_gap: report.relation.account_gap,
      rec_entered: recEntered, rec_kept: recKept.length, rec_rejected: recRejected.length,
      total_kept: kept.length + recKept.length,
    },
    note: `literature: ${assertionsEntered} assertions -> ${kept.length} kept / ${rejected.length} rejected`
      + `; guideline: ${recEntered} -> ${recKept.length} kept / ${recRejected.length} rejected`,
  };
}

function countBy(rows, field) {
  const out = {};
  for (const r of rows) {
    const k = r[field] ?? 'null';
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

/* ------------------------------------------------------------------ L4 */

const LEVEL_SCORE = {
  guideline: 1.00, systematic_review: 0.90, rct: 0.85,
  prospective_cohort: 0.70, retrospective_cohort: 0.55,
  case_series: 0.40, case_report: 0.25, other: 0.35,
};

function evidenceLevel(docType, title) {
  const t = `${docType || ''} ${String(title || '').slice(0, 120)}`.toLowerCase();
  if (t.includes('guideline') || t.includes('consensus') || t.includes('statement')) return 'guideline';
  if (t.includes('meta') || t.includes('systematic review')) return 'systematic_review';
  if (t.includes('randomi') || t.includes('phase iii') || t.includes('phase 3')) return 'rct';
  if (t.includes('prospective')) return 'prospective_cohort';
  if (t.includes('retrospective') || t.includes('cohort')) return 'retrospective_cohort';
  if (t.includes('case series') || t.includes('series')) return 'case_series';
  if (t.includes('case report')) return 'case_report';
  return 'other';
}

function firstAuthor(authors) {
  return normalizeTerm(String(authors || '').split(/[,;]/)[0] || 'unknown').slice(0, 24) || 'unknown';
}

function gammaln(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

function betacf(a, b, x) {
  const MAXIT = 200, EPS = 3e-12, FPMIN = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

export function betaCdf(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(gammaln(a + b) - gammaln(a) - gammaln(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2)
    ? bt * betacf(a, b, x) / a
    : 1 - bt * betacf(b, a, 1 - x) / b;
}

const PPF_CACHE = new Map();
export function betaQuantile(q, a, b) {
  const key = `${q}|${a.toFixed(2)}|${b.toFixed(2)}`;
  if (PPF_CACHE.has(key)) return PPF_CACHE.get(key);
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (betaCdf(mid, a, b) < q) lo = mid; else hi = mid;
  }
  const v = (lo + hi) / 2;
  PPF_CACHE.set(key, v);
  return v;
}

function effectiveSupport(pids, papersById, levelOf) {
  const clusters = new Map();
  for (const pid of pids) {
    const p = papersById.get(pid) || {};
    const level = LEVEL_SCORE[levelOf.get(pid) || 'other'] ?? 0.35;
    const key = `${firstAuthor(p.authors)}|${String(p.journal || '').toLowerCase().slice(0, 30)}|${Math.floor((Number(p.year) || 0) / 2)}`;
    clusters.set(key, Math.max(clusters.get(key) || 0, level));
  }
  let sum = 0;
  for (const v of clusters.values()) sum += v;
  return { nEff: sum, clusters: clusters.size };
}

export async function l4_materialise(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'L4');
  ensureDir(dir);

  const triples = readJsonl(path.join(dirOf(cfg, 'L3'), 'triples_validated.jsonl'));
  const recs = readJsonl(path.join(dirOf(cfg, 'L3'), 'recommendations_validated.jsonl'));
  const papers = papersOf(cfg);
  const papersById = new Map(papers.map((p) => [p.pid, p]));
  const levelOf = new Map(papers.map((p) => [p.pid, evidenceLevel(p.doc_type, p.title)]));

  const evidence = [];
  const negativeEvidence = [];
  const assertByEdge = new Map();
  const discussByEdge = new Map();
  const evidenceCount = new Map();
  const partCount = { M1: 0, M2: 0, M3: 0, M4: 0, M5: 0 };

  const addEvidence = (e) => {
    evidence.push(e);
    const key = e.edge_id;
    evidenceCount.set(key, (evidenceCount.get(key) || 0) + 1);
    if (e.judgement === 'ASSERTED') {
      if (!assertByEdge.has(key)) assertByEdge.set(key, new Set());
      assertByEdge.get(key).add(e.pid);
    } else {
      if (!discussByEdge.has(key)) discussByEdge.set(key, new Set());
      discussByEdge.get(key).add(e.pid);
    }
    partCount[e.part] = (partCount[e.part] || 0) + 1;
  };

  for (const t of triples) {
    const edge_id = `${t.head}|${t.relation}|${t.tail}`;
    addEvidence({
      edge_id,
      head: t.head,
      relation: t.relation,
      tail: t.tail,
      judgement: t.judgement,
      certainty: t.certainty,
      pid: t.pid,
      chunk_id: t.chunk_id,
      module: t.module,
      part: ['M1', 'M2', 'M3', 'M4'].includes(t.module) ? t.module : 'M1',
      section: t.section,
      evidence_scope: t.evidence_scope,
      evidence_span: t.evidence_span,
      rationale: t.rationale,
      context_stage: t.context_stage,
      context_histology: t.context_histology,
      context_population: t.context_population,
      effect_direction: t.effect_direction,
      effect_size: t.effect_size,
      effect_ci: t.effect_ci,
      effect_n: t.effect_n,
      evidence_level: levelOf.get(t.pid) || 'other',
      negated_evidence: !!t.negated_evidence,
    });
  }

  // M5 recommendations: guideline records form therapeutic evidence. Records
  // whose direction is "against" are retained as negative evidence and never
  // enter a positive edge.
  for (const r of recs) {
    const base = {
      head: r.treatment,
      relation: 'treats',
      tail: r.disease,
      pid: r.pid,
      chunk_id: r.chunk_id,
      module: 'M5',
      part: 'M5',
      section: r.section,
      evidence_scope: r.evidence_scope,
      evidence_span: r.evidence_span,
      rationale: r.rationale,
      certainty: r.certainty,
      evidence_level: 'guideline',
      recommendation: {
        line: r.line, stage: r.stage, histology: r.histology, marker: r.marker,
        strength: r.strength, direction: r.direction,
      },
    };
    if (r.direction === 'against') {
      negativeEvidence.push({
        ...base,
        edge_id: `${base.head}|treats|${base.tail}`,
        judgement: 'NEGATIVE',
      });
      continue;
    }
    addEvidence({
      ...base,
      edge_id: `${base.head}|treats|${base.tail}`,
      judgement: 'ASSERTED',
      certainty: r.strength === 'strong' ? 'high' : (r.certainty || 'medium'),
    });
  }

  // ---- aggregate edges
  const edgeKeys = new Set([...assertByEdge.keys(), ...discussByEdge.keys()]);
  const edges = [];
  for (const key of [...edgeKeys].sort()) {
    const first = key.indexOf('|');
    const last = key.lastIndexOf('|');
    const head = key.slice(0, first);
    const relation = key.slice(first + 1, last);
    const tail = key.slice(last + 1);
    const A = assertByEdge.get(key) || new Set();
    const D = discussByEdge.get(key) || new Set();
    const union = new Set([...A, ...D]);
    const a = effectiveSupport(A, papersById, levelOf);
    const m = effectiveSupport([...D].filter((p) => !A.has(p)), papersById, levelOf);
    const alpha = 1 + a.nEff;
    const beta = 1 + m.nEff;
    const mean = alpha / (alpha + beta);
    const lo = betaQuantile(0.05, alpha, beta);
    const hi = betaQuantile(0.95, alpha, beta);
    const tier = lo >= 0.80 ? 'core' : lo >= 0.50 ? 'extended' : 'candidate';
    const maxLevel = [...A].map((p) => levelOf.get(p) || 'other')
      .sort((x, y) => (LEVEL_SCORE[y] || 0) - (LEVEL_SCORE[x] || 0))[0] || 'none';

    edges.push({
      edge_id: key,
      head,
      relation,
      tail,
      evidence_count: evidenceCount.get(key) || 0,
      papers_asserted: A.size,
      papers_discussed: union.size,
      negative_ratio: +(1 - A.size / Math.max(1, union.size)).toFixed(4),
      n_eff: +a.nEff.toFixed(3),
      m_eff: +m.nEff.toFixed(3),
      independent_clusters: a.clusters,
      posterior_mean: +mean.toFixed(4),
      posterior_lo: +lo.toFixed(4),
      posterior_hi: +hi.toFixed(4),
      tier,
      max_evidence_level: maxLevel,
      evidence_pids: [...union].sort(),
      asserting_pids: [...A].sort(),
      conflict_flag: D.size > 0 && A.size > 0,
      independence_proxy: true,
    });
  }

  // ---- selection quantities
  const tailDeg = new Map();
  const headDeg = new Map();
  for (const e of edges) {
    tailDeg.set(e.tail, (tailDeg.get(e.tail) || 0) + 1);
    headDeg.set(e.head, (headDeg.get(e.head) || 0) + 1);
  }
  const nEdges = Math.max(1, edges.length);
  for (const e of edges) {
    const td = tailDeg.get(e.tail) || 1;
    const hd = headDeg.get(e.head) || 1;
    e.tail_degree = td;
    e.specificity = +(1 / td).toFixed(5);
    e.cond_prob = +(1 / hd).toFixed(5);
    const p = (hd / nEdges) * (td / nEdges);
    e.lift = p > 0 ? +((1 / nEdges) / p).toFixed(4) : 0;
  }

  // ---- nodes (with optional corpus coverage)
  const bundle = bundleFor(cfg);
  const gaz = new Gazetteer(bundle.gazetteer, {
    nPapers: bundle.ontology?.corpus?.total_papers || papers.length,
    maxDfFrac: 1,
  });
  const edgesAdjacent = new Map();
  const papersByNode = new Map();
  const outDeg = new Map();
  const inDeg = new Map();
  for (const e of edges) {
    outDeg.set(e.head, (outDeg.get(e.head) || 0) + 1);
    inDeg.set(e.tail, (inDeg.get(e.tail) || 0) + 1);
    edgesAdjacent.set(e.head, (edgesAdjacent.get(e.head) || 0) + 1);
    edgesAdjacent.set(e.tail, (edgesAdjacent.get(e.tail) || 0) + 1);
  }
  for (const e of evidence) {
    for (const node of [e.head, e.tail]) {
      if (!papersByNode.has(node)) papersByNode.set(node, new Set());
      papersByNode.get(node).add(e.pid);
    }
  }

  let papersDiscussed = new Map();
  if (stage.computeCoverage !== false) {
    const chunks = readJsonl(path.join(dirOf(cfg, 'A5'), 'chunks.jsonl'));
    const pairs = new Set();
    for (const c of chunks) {
      const hits = gaz.match(words(c.text));
      for (const set of hits.values()) {
        for (const term of set) pairs.add(`${c.pid}\u0001${term}`);
      }
    }
    papersDiscussed = new Map();
    for (const p of pairs) {
      const term = p.split('\u0001')[1];
      papersDiscussed.set(term, (papersDiscussed.get(term) || 0) + 1);
    }
  }

  const nodes = [...new Set([...outDeg.keys(), ...inDeg.keys()])].sort().map((node) => {
    const withEdges = papersByNode.get(node)?.size || 0;
    const discussed = papersDiscussed.get(node) || 0;
    return {
      node,
      type: gaz.typeOf(node) || 'Entity',
      out_degree: outDeg.get(node) || 0,
      in_degree: inDeg.get(node) || 0,
      edges_adjacent: edgesAdjacent.get(node) || 0,
      papers_with_edges: withEdges,
      papers_discussed: discussed,
      coverage_ratio: discussed ? +(withEdges / discussed).toFixed(4) : 0,
      scope: 'in_scope',
    };
  });

  // ---- inverted index
  const byPaper = new Map();
  for (const e of evidence) {
    if (!byPaper.has(e.pid)) byPaper.set(e.pid, new Set());
    byPaper.get(e.pid).add(e.edge_id);
  }
  fs.mkdirSync(path.join(dir, 'inverted_index'), { recursive: true });
  writeJsonl(path.join(dir, 'inverted_index', 'paper_to_edges.jsonl'),
    [...byPaper.keys()].sort().map((pid) => ({
      pid, edges: [...byPaper.get(pid)].sort(), n_edges: byPaper.get(pid).size,
    })));

  // ---- write graph
  writeJsonl(path.join(dir, 'nodes.jsonl'), nodes);
  writeJsonl(path.join(dir, 'edges.jsonl'), edges);
  writeJsonl(path.join(dir, 'evidence.jsonl'), evidence);
  writeJsonl(path.join(dir, 'negative_evidence.jsonl'), negativeEvidence);

  const tiers = countBy(edges, 'tier');
  const relationCounts = countBy(edges, 'relation');
  const conflictEdges = edges.filter((e) => e.conflict_flag).length;
  const multiPaper = edges.filter((e) => e.papers_discussed >= 2).length;
  const rctEdges = edges.filter((e) => e.max_evidence_level === 'rct').length;
  const report = {
    generated_at: new Date().toISOString(),
    nodes: nodes.length,
    edges: edges.length,
    evidence_records: evidence.length,
    negative_evidence_records: negativeEvidence.length,
    evidence_without_span: evidence.filter((e) => !e.evidence_span).length,
    parts: partCount,
    tiers,
    relations: relationCounts,
    asserted: evidence.filter((e) => e.judgement === 'ASSERTED').length,
    discussed: evidence.filter((e) => e.judgement === 'DISCUSSED').length,
    conflict_edges: conflictEdges,
    multi_paper_edges: multiPaper,
    rct_edges: rctEdges,
    truncated_edges: 0,
  };
  writeJson(path.join(dir, 'graph_report.json'), report);

  return {
    metrics: {
      nodes: nodes.length, edges: edges.length, evidence: evidence.length,
      negative_evidence: negativeEvidence.length,
      conflict_edges: conflictEdges, multi_paper_edges: multiPaper, rct_edges: rctEdges,
      core: tiers.core || 0, extended: tiers.extended || 0, candidate: tiers.candidate || 0,
    },
    note: `${nodes.length} nodes / ${edges.length} edges / ${evidence.length} evidence records`
      + ` (M1 ${partCount.M1}, M2 ${partCount.M2}, M3 ${partCount.M3}, M4 ${partCount.M4}, M5 ${partCount.M5})`,
  };
}
