// Domain Characterisation Layer (B1-B4).
//
// B1  bibliometrics
// B2  topic discovery
// B3  topic -> module derivation, plus the guideline subset M5
// B4  ontology and contract compilation, module assignment
//
// The offline implementations here are deliberately small and deterministic.
// They are reference implementations, not substitutes for the production
// stack (BERTopic / c-TF-IDF / UMAP / HDBSCAN, networkx strategic map). A
// production adapter can replace any of them through a `command` stage; the
// output schema is what the rest of the pipeline depends on.

import fs from 'node:fs';
import path from 'node:path';
import {
  ensureDir, readJson, writeJson, readJsonl, writeJsonl,
  normalizeTerm, tokenize, mean,
} from '../util.mjs';
import { loadOntology, validateBundle, indexContracts } from '../ontology.mjs';

const dirOf = (cfg, layer) => cfg.layerDir(layer);

/* ------------------------------------------------------------------ B1 */

const STOP = new Set(('the of and in for with on to a an is are was were be by as at from that this these those '
  + 'we our it its can may also not but or if than then there their they has have had been more most such which '
  + 'using used use study studies results result patients patient method methods conclusion conclusions background '
  + 'objective objectives purpose aims aim between among during after before both all any each other into over under '
  + 'however therefore these those was were been being').split(/\s+/));

function linearFit(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: 0, intercept: ys[0] || 0, r2: 0 };
  const mx = mean(xs);
  const my = mean(ys);
  let cov = 0, varx = 0, ssTot = 0, ssRes = 0;
  for (let i = 0; i < n; i++) {
    cov += (xs[i] - mx) * (ys[i] - my);
    varx += (xs[i] - mx) ** 2;
  }
  const slope = varx ? cov / varx : 0;
  const intercept = my - slope * mx;
  for (let i = 0; i < n; i++) {
    ssTot += (ys[i] - my) ** 2;
    ssRes += (ys[i] - (intercept + slope * xs[i])) ** 2;
  }
  return { slope, intercept, r2: ssTot ? 1 - ssRes / ssTot : 0 };
}

export async function b1_bibliometrics(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'B1');
  ensureDir(dir);
  const papers = readJsonl(path.join(dirOf(cfg, 'A5'), 'papers.jsonl'));

  const years = papers.map((p) => Number(p.year)).filter((y) => Number.isFinite(y));
  const ys = [...new Set(years)].sort((a, b) => a - b);
  const counts = ys.map((y) => years.filter((x) => x === y).length);

  let cagr = 0;
  if (ys.length > 1 && counts[0]) cagr = Math.pow(counts[counts.length - 1] / counts[0], 1 / (ys.length - 1)) - 1;

  const fit = linearFit(ys, counts.map((c) => Math.log(Math.max(1, c))));

  const journals = {};
  for (const p of papers) if (p.journal) journals[p.journal] = (journals[p.journal] || 0) + 1;
  const topJournals = Object.entries(journals).sort((a, b) => b[1] - a[1]).slice(0, 15)
    .map(([journal, n]) => ({ journal, n }));

  // Bradford core: the smallest set of journals carrying one third of papers.
  const sortedJournals = Object.entries(journals).sort((a, b) => b[1] - a[1]);
  const target = papers.length / 3;
  let cumulative = 0;
  const bradford = [];
  for (const [journal, n] of sortedJournals) {
    if (cumulative >= target) break;
    bradford.push({ journal, n });
    cumulative += n;
  }

  // Author productivity (Lotka). Parse comma/semicolon separated author lists.
  const authorCount = {};
  for (const p of papers) {
    const names = String(p.authors || '').split(/[;,]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (const a of new Set(names)) authorCount[a] = (authorCount[a] || 0) + 1;
  }
  const authorFreq = {};
  for (const n of Object.values(authorCount)) authorFreq[n] = (authorFreq[n] || 0) + 1;
  const lotka = [];
  for (const [n, freq] of Object.entries(authorFreq)) {
    if (Number(n) >= 1) lotka.push({ n: Number(n), share: freq / Math.max(1, Object.keys(authorCount).length) });
  }
  const lotkaFit = lotka.length >= 3
    ? linearFit(lotka.map((x) => Math.log10(x.n)), lotka.map((x) => Math.log10(Math.max(1e-9, x.share))))
    : { slope: null, r2: null };

  // Keyword co-occurrence.
  const kw = new Map();
  for (const p of papers) {
    const terms = String(p.keywords || '').split(/[;,]/).map((s) => normalizeTerm(s)).filter(Boolean);
    for (const t of new Set(terms)) kw.set(t, (kw.get(t) || 0) + 1);
  }
  const topKeywords = [...kw.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)
    .map(([term, n]) => ({ term, n }));

  const fulltext = papers.filter((p) => p.scope === 'fulltext').length;
  const out = {
    method: 'reference-offline',
    production_note: 'Production bibliometrics (Bradford/Lotka/co-occurrence network/Callon strategic map) can replace this stage via a command adapter with the same output schema.',
    generated_at: new Date().toISOString(),
    n_papers: papers.length,
    window: ys.length ? [ys[0], ys[ys.length - 1]] : null,
    year_counts: Object.fromEntries(ys.map((y, i) => [y, counts[i]])),
    cagr: +cagr.toFixed(4),
    log_linear_slope_per_year: +fit.slope.toFixed(4),
    r2: +fit.r2.toFixed(4),
    n_journals: Object.keys(journals).length,
    top_journals: topJournals,
    bradford_core: bradford,
    n_authors: Object.keys(authorCount).length,
    lotka_exponent: lotkaFit.slope === null ? null : +(-lotkaFit.slope).toFixed(4),
    lotka_r2: lotkaFit.r2 === null ? null : +lotkaFit.r2.toFixed(4),
    top_keywords: topKeywords,
    fulltext,
    fulltext_rate: papers.length ? +(fulltext / papers.length).toFixed(4) : 0,
  };
  writeJson(path.join(dir, 'bibliometrics.json'), out);

  return {
    metrics: {
      n_papers: out.n_papers, journals: out.n_journals, authors: out.n_authors,
      cagr: out.cagr, slope: out.log_linear_slope_per_year, r2: out.r2,
      fulltext_rate: out.fulltext_rate,
    },
    note: `${out.n_papers} papers / ${out.n_journals} journals; CAGR ${(out.cagr * 100).toFixed(2)}%, log-linear ${(out.log_linear_slope_per_year * 100).toFixed(2)}%/yr (R2=${out.r2})`,
  };
}

/* ------------------------------------------------------------------ B2 */

export async function b2_topics(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'B2');
  ensureDir(dir);
  const papers = readJsonl(path.join(dirOf(cfg, 'A5'), 'papers.jsonl'));
  const N = papers.length || 1;
  const K = Number(stage.nTopics || 12);

  const docTf = papers.map((p) => {
    const m = new Map();
    for (const t of tokenize(`${p.title} ${p.abstract || ''}`)) {
      if (STOP.has(t) || t.length < 4) continue;
      m.set(t, (m.get(t) || 0) + 1);
    }
    return m;
  });

  const df = new Map();
  for (const m of docTf) for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);

  const maxDf = Math.max(2, Math.floor(N * 0.6));
  const seedOf = docTf.map((m) => {
    let best = null, bestScore = 0;
    for (const [t, c] of m) {
      const d = df.get(t) || 1;
      if (d > maxDf) continue;
      const s = c * Math.log(N / d);
      if (s > bestScore || (s === bestScore && best && t < best)) { bestScore = s; best = t; }
    }
    return best;
  });

  const groups = new Map();
  seedOf.forEach((seed, i) => {
    if (!seed) return;
    if (!groups.has(seed)) groups.set(seed, { seed, docs: [], terms: new Map() });
    const g = groups.get(seed);
    g.docs.push(papers[i].pid);
    for (const [t, c] of docTf[i]) g.terms.set(t, (g.terms.get(t) || 0) + c);
  });

  const topics = [...groups.values()]
    .map((g) => ({
      seed: g.seed,
      size: g.docs.length,
      terms: [...g.terms.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t]) => t),
      pids: g.docs,
    }))
    .sort((a, b) => b.size - a.size || a.seed.localeCompare(b.seed))
    .slice(0, K)
    .map((t, i) => ({ id: i, ...t }));

  const outliers = seedOf.filter((s) => !s).length;
  writeJson(path.join(dir, 'topics.json'), {
    method: 'reference-offline',
    production_note: 'Production topic discovery (text embeddings -> UMAP -> HDBSCAN* -> c-TF-IDF) can replace this stage via a command adapter.',
    generated_at: new Date().toISOString(),
    n_papers: papers.length,
    requested_topics: K,
    n_topics: topics.length,
    outlier_docs: outliers,
    outlier_rate: +(outliers / N).toFixed(4),
    topics,
  });

  return {
    metrics: { n_papers: papers.length, n_topics: topics.length, largest: topics[0] ? topics[0].size : 0, outliers },
    note: `${topics.length} reference topics (largest ${topics[0] ? topics[0].size : 0} papers), ${outliers} outliers`,
  };
}

/* ------------------------------------------------------------------ B3 */

const GUIDELINE_RE = /guideline|consensus|recommendation|position statement|management review/i;

export async function b3_modules(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'B3');
  ensureDir(dir);
  const t = readJson(path.join(dirOf(cfg, 'B2'), 'topics.json'));
  const papers = readJsonl(path.join(dirOf(cfg, 'A5'), 'papers.jsonl'));
  const K = Number(stage.nModules || 4);
  const labels = stage.labels || (
    cfg.modules || [
      { id: 'M1', label: 'Imaging diagnosis and interventional sampling' },
      { id: 'M2', label: 'Therapy, molecular typing and immune toxicity' },
      { id: 'M3', label: 'Infectious and inflammatory mimics' },
      { id: 'M4', label: 'Morphology, vascular and rare lesions' },
    ]
  );

  const sorted = [...t.topics].sort((a, b) => b.size - a.size || a.seed.localeCompare(b.seed));
  const per = Math.max(1, Math.ceil(sorted.length / K));
  const modules = [];
  for (let i = 0; i < K; i++) {
    const slice = sorted.slice(i * per, (i + 1) * per);
    if (!slice.length) continue;
    modules.push({
      id: labels[i]?.id || `M${i + 1}`,
      label: labels[i]?.label || slice[0].seed,
      size: slice.reduce((a, x) => a + x.size, 0),
      n_topics: slice.length,
      topics: slice.map((x) => x.id),
      terms: [...new Set(slice.flatMap((x) => x.terms))].slice(0, 12),
    });
  }

  // Paper -> module, using the largest topic the paper belongs to.
  const topicOf = new Map();
  for (const topic of t.topics) for (const pid of topic.pids) {
    const prev = topicOf.get(pid);
    if (!prev || topic.size > prev.size) topicOf.set(pid, topic);
  }
  const moduleOfTopic = new Map();
  for (const m of modules) for (const tid of m.topics) moduleOfTopic.set(tid, m.id);
  const paperModules = {};
  for (const p of papers) {
    const topic = topicOf.get(p.pid);
    paperModules[p.pid] = (topic && moduleOfTopic.get(topic.id)) || modules[0]?.id || 'M1';
  }

  const guidelinePapers = papers
    .filter((p) => GUIDELINE_RE.test(`${p.title} ${p.doc_type || ''}`))
    .map((p) => ({ pid: p.pid, title: p.title, year: p.year, journal: p.journal, doc_type: p.doc_type }));

  writeJson(path.join(dir, 'modules.json'), {
    method: 'reference-offline',
    production_note: 'Production module derivation uses Ward clustering on topic centroids with bootstrap ARI selection of K.',
    generated_at: new Date().toISOString(),
    n_topics: sorted.length,
    n_modules: modules.length,
    modules,
    m5: {
      id: 'M5',
      label: 'Curated guideline layer',
      note: 'M5 is not a disjoint topic: it is the guideline/consensus subset of the same corpus and overlaps M1-M4.',
      candidate_papers: guidelinePapers.length,
    },
  });
  writeJson(path.join(dir, 'paper_modules.json'), paperModules);
  writeJsonl(path.join(dir, 'guideline_papers.jsonl'), guidelinePapers);

  return {
    metrics: {
      n_topics: sorted.length, n_modules: modules.length,
      assigned: modules.reduce((a, m) => a + m.n_topics, 0),
      guideline_papers: guidelinePapers.length,
    },
    note: `${sorted.length} topics -> ${modules.length} modules; ${guidelinePapers.length} guideline candidates for M5`,
  };
}

/* ------------------------------------------------------------------ B4 */

export async function b4_ontology(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'B4');
  ensureDir(dir);

  const bundle = loadOntology(cfg);
  const report = validateBundle(bundle);
  const { ontology, contracts, gazetteer } = bundle;
  const index = indexContracts(contracts);

  // Contracts that exist for every declared relation?
  const relations = (ontology.relations || []).map((r) => (typeof r === 'string' ? r : r.id));
  const missing = relations.filter((r) => !index.byRelation.has(r));

  const snapshot = {
    ...ontology,
    compiled_at: new Date().toISOString(),
    bundle: {
      entity_types: report.counts.entity_types,
      relations: report.counts.relations,
      relation_families: report.counts.relation_families,
      contracts: report.counts.contracts,
      gazetteer_terms: report.counts.gazetteer_terms,
      missing_contract_relations: missing,
    },
  };
  writeJson(path.join(dir, 'ontology.snapshot.json'), snapshot);
  fs.mkdirSync(path.join(dir, 'contracts'), { recursive: true });
  for (const c of contracts) {
    fs.copyFileSync(path.join(cfg.ontology.contractsDir, c._file), path.join(dir, 'contracts', c._file));
  }
  fs.copyFileSync(cfg.ontology.gazetteer, path.join(dir, 'gazetteer.jsonl'));

  // --- module assignment
  const chunks = readJsonl(path.join(dirOf(cfg, 'A5'), 'chunks.jsonl'));
  const paperModules = readJson(path.join(dirOf(cfg, 'B3'), 'paper_modules.json'));
  const guideline = new Set(readJsonl(path.join(dirOf(cfg, 'B3'), 'guideline_papers.jsonl')).map((p) => p.pid));

  const mChunks = chunks.map((c) => ({ ...c, module: paperModules[c.pid] || 'M1' }));
  writeJsonl(path.join(dirOf(cfg, 'A5'), 'chunks.jsonl'), mChunks);

  // M5 is an overlapping extraction mode: the same chunks are also routed
  // through the guideline prompt, never replacing their M1-M4 assignment.
  const guidelineChunks = mChunks.filter((c) => guideline.has(c.pid)).map((c) => ({ ...c, module: 'M5' }));
  writeJsonl(path.join(dir, 'guideline_chunks.jsonl'), guidelineChunks);

  const byModule = {};
  for (const c of mChunks) byModule[c.module] = (byModule[c.module] || 0) + 1;
  const papersByModule = {};
  for (const p of readJsonl(path.join(dirOf(cfg, 'A5'), 'papers.jsonl'))) {
    const m = paperModules[p.pid] || 'M1';
    papersByModule[m] = (papersByModule[m] || 0) + 1;
  }

  writeJson(path.join(dir, 'bundle_report.json'), {
    generated_at: new Date().toISOString(),
    valid: report.ok,
    error_count: report.errors.length,
    errors: report.errors,
    counts: report.counts,
    missing_contract_relations: missing,
    missing_contract_relations_count: missing.length,
    contracts_per_relation: Object.fromEntries([...index.byRelation].map(([r, cs]) => [r, cs.length])),
    modules: { chunks_by_module: byModule, papers_by_module: papersByModule, guideline_chunks: guidelineChunks.length },
  });

  if (!report.ok) {
    throw new Error(`ontology bundle is invalid (${report.errors.length} error(s)): ${report.errors.slice(0, 3).join('; ')}`);
  }

  return {
    metrics: {
      entity_types: report.counts.entity_types,
      relations: report.counts.relations,
      contracts: report.counts.contracts,
      gazetteer: report.counts.gazetteer_terms,
      missing_contracts: missing.length,
      guideline_chunks: guidelineChunks.length,
      error_count: report.errors.length,
    },
    note: `bundle valid: ${report.counts.entity_types} types, ${report.counts.relations} relations, `
      + `${report.counts.contracts} contracts, ${report.counts.gazetteer_terms} gazetteer terms; `
      + `${guidelineChunks.length} M5 chunks`,
  };
}
