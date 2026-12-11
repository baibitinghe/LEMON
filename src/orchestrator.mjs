// Orchestrator: order, gates, ledger, report.
//
// Three non-negotiable rules:
//   1. A failed gate stops the run by default; an invalid graph is not
//      promoted as finished.
//   2. Rejections are attributed, never silently dropped (enforced by gates).
//   3. Every model call is ledgered, including failures.

import path from 'node:path';
import fs from 'node:fs';
import { exists, ensureDir, log as L, color, flag } from './util.mjs';
import { makeContext, evaluateGates, printGates, summarize, CHECK_TYPES } from './gates.mjs';
import { runStage } from './stages/index.mjs';
import { LLMClient } from './llm/client.mjs';
import { Ledger } from './llm/ledger.mjs';
import * as Rep from './report.mjs';

/* ------------------------------------------------------------------ doctor */

export async function doctor(cfg, opts = {}) {
  const issues = [];
  const notes = [];

  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) issues.push(`Node ${process.versions.node} is too old (need >= 18)`);
  else notes.push(`Node v${process.versions.node}`);

  if (!exists(cfg.paths.outDir)) {
    try { ensureDir(cfg.paths.outDir); notes.push(`output directory created: ${cfg.paths.outDir}`); }
    catch (e) { issues.push(`output directory not writable: ${cfg.paths.outDir} (${e.message})`); }
  } else {
    try { fs.accessSync(cfg.paths.outDir, fs.constants.W_OK); notes.push(`output directory writable: ${cfg.paths.outDir}`); }
    catch { issues.push(`output directory not writable: ${cfg.paths.outDir}`); }
  }
  ensureDir(cfg.paths.stagingDir);

  const input = opts.input || cfg.paths.inputFile;
  if (input) {
    if (exists(input)) notes.push(`input file present: ${input}`);
    else issues.push(`input file missing: ${input}`);
  } else {
    notes.push('no input file configured (pass --input to override)');
  }

  for (const [label, p] of [
    ['ontology', cfg.ontology.file],
    ['contracts directory', cfg.ontology.contractsDir],
    ['gazetteer', cfg.ontology.gazetteer],
  ]) {
    if (exists(p)) notes.push(`${label} present: ${p}`);
    else issues.push(`${label} missing: ${p}`);
  }

  const client = new LLMClient({ cfg, ledger: new Ledger(cfg.llm.ledgerAbs) });
  if (client.credentialsReady()) notes.push(`model ready: ${cfg.llm.provider} / ${cfg.llm.model}`);
  else issues.push(`model credentials not ready: ${client.credentialHint()}`);

  const needsModel = cfg.order.filter((s) => s.needsModel);
  notes.push(`${cfg.order.length} stages; ${needsModel.length} declare a model call: ${needsModel.map((s) => s.id).join(', ') || '(none)'}`);

  for (const s of cfg.order) {
    if (s.kind === 'command') {
      const cwd = path.resolve(cfg.absRoot, s.cwd || '.');
      if (!exists(cwd)) issues.push(`stage ${s.id}: working directory missing: ${cwd}`);
      if (s.expectPath && !exists(path.resolve(cwd, s.expectPath))) {
        issues.push(`stage ${s.id}: script missing: ${s.expectPath} (relative to ${cwd})`);
      }
      if (!s.expectPath) notes.push(`stage ${s.id}: no expectPath, script existence cannot be pre-checked`);
    }
  }

  const allGates = [
    ...cfg.order.flatMap((s) => (s.gates || []).map((g) => ({ ...g, _where: `stage ${s.id}` }))),
    ...Object.entries(cfg.layerGates || {}).flatMap(([layer, gs]) =>
      (gs || []).map((g) => ({ ...g, _where: `layer ${layer}` }))),
  ];
  for (const g of allGates) {
    if (!CHECK_TYPES.includes(g.type)) issues.push(`${g._where}: unknown gate type ${g.type}`);
  }
  notes.push(`${allGates.length} gates; types: ${[...new Set(allGates.map((g) => g.type))].join(', ') || '(none)'}`);

  return { issues, notes };
}

/* ------------------------------------------------------------------ plan */

export function plan(cfg) {
  const byLayer = new Map();
  for (const s of cfg.order) {
    if (!byLayer.has(s.layer)) byLayer.set(s.layer, []);
    byLayer.get(s.layer).push(s);
  }
  const lines = [];
  lines.push(`Graph: ${cfg.name}`);
  lines.push(`Output: ${cfg.paths.outDir}`);
  lines.push(`Model: ${cfg.llm.provider} / ${cfg.llm.model} (concurrency ${cfg.llm.concurrency})`);
  lines.push('');
  let i = 0;
  for (const [layer, stages] of byLayer) {
    lines.push(`[${layer}]`);
    for (const s of stages) {
      i++;
      const tag = s.needsModel ? color.yellow('model') : color.dim('deterministic');
      const gates = (s.gates || []).length;
      lines.push(`  ${String(i).padStart(2)}. ${s.id.padEnd(22)} ${tag}  ${s.title || ''}${gates ? `  (${gates} gates)` : ''}`);
    }
    const lg = (cfg.layerGates || {})[layer] || [];
    if (lg.length) lines.push(`      + layer gates: ${lg.length} (${lg.map((g) => g.name || g.type).join(', ')})`);
  }
  const modelStages = cfg.order.filter((s) => s.needsModel);
  lines.push('');
  lines.push(`> Design rule: only ${modelStages.map((s) => s.id).join('/') || '(none)'} call a model; everything else reruns offline.`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ run */

export async function runPipeline(cfg, opts = {}) {
  const dryRun = flag(opts['dry-run']) || flag(opts.dryRun);
  const continueOnFail = flag(opts['continue-on-fail']);
  const input = opts.input ? path.resolve(opts.input) : cfg.paths.inputFile;

  ensureDir(cfg.paths.outDir);
  ensureDir(cfg.paths.stagingDir);

  if (dryRun) {
    L.info(plan(cfg));
    L.info('');
    L.ok('dry run: nothing was executed, no API was called, no artefact was written.');
    return { aborted: null, dryRun: true, gateSummary: { total: 0, passed: 0, failed: [] }, stageLog: [], reportFile: null };
  }

  const ledger = new Ledger(cfg.llm.ledgerAbs);
  const client = new LLMClient({ cfg, ledger });
  const ctx = { cfg, client, ledger, dryRun, input, gateCtx: makeContext(cfg) };

  const before = Rep.snapshot(cfg);
  L.info('');
  L.info(color.bold(`Graph: ${cfg.name}`));
  L.info(`Model: ${cfg.llm.provider} / ${cfg.llm.model}`);
  L.info(`Before: ${before.nodes.size} nodes / ${before.edges.size} edges / ${before.nEvidence} evidence records`);
  L.info('');

  const allGateResults = [];
  const stageLog = [];
  let aborted = null;
  let lastLayer = null;

  for (let i = 0; i < cfg.order.length; i++) {
    const s = cfg.order[i];
    if (lastLayer && lastLayer !== s.layer) {
      const lg = (cfg.layerGates || {})[lastLayer] || [];
      if (lg.length) {
        const res = evaluateGates(lg, ctx.gateCtx);
        allGateResults.push(...res.map((r) => ({ ...r, where: `layer ${lastLayer}` })));
        const ok = printGates(res, (m) => L.info('    ' + m));
        if (!ok && !continueOnFail) { aborted = `layer gate failed: ${lastLayer}`; break; }
      }
    }
    lastLayer = s.layer;

    L.step(`[${i + 1}/${cfg.order.length}] ${s.layer} - ${s.id}${s.title ? ` - ${s.title}` : ''}`);
    const t0 = Date.now();
    let result;
    try {
      result = await runStage(s, ctx);
    } catch (e) {
      stageLog.push({ id: s.id, layer: s.layer, ok: false, ms: Date.now() - t0, error: e.message });
      L.err(`  ${e.message}`);
      aborted = `stage ${s.id} failed`;
      break;
    }
    stageLog.push({ id: s.id, layer: s.layer, ok: true, ms: Date.now() - t0, metrics: result?.metrics || {}, note: result?.note });
    if (result?.note) L.info(`  ${result.note}`);
    if (result?.metrics && Object.keys(result.metrics).length) {
      L.dim('  ' + Object.entries(result.metrics).map(([k, v]) => `${k}=${v}`).join('  '));
      ctx.gateCtx.setMetrics(result.metrics);
    }

    if (s.gates && s.gates.length) {
      const res = evaluateGates(s.gates, ctx.gateCtx);
      allGateResults.push(...res.map((r) => ({ ...r, where: `stage ${s.id}` })));
      const ok = printGates(res, (m) => L.info('    ' + m));
      if (!ok && !continueOnFail) { aborted = `gate failed at stage ${s.id}`; break; }
    }
  }

  if (!aborted) {
    const lg = (cfg.layerGates || {})[lastLayer] || [];
    if (lg.length) {
      const res = evaluateGates(lg, ctx.gateCtx);
      allGateResults.push(...res.map((r) => ({ ...r, where: `layer ${lastLayer}` })));
      const ok = printGates(res, (m) => L.info('    ' + m));
      if (!ok && !continueOnFail) aborted = `layer gate failed: ${lastLayer}`;
    }
  }

  const after = Rep.snapshot(cfg);
  const d = Rep.diff(before, after);
  const gateSummary = summarize(allGateResults);

  const provenance = {
    pipeline: cfg.order.map((s) => `${s.layer}:${s.id}${s.needsModel ? '(model)' : ''}`),
    model: { provider: cfg.llm.provider, model: cfg.llm.model, temperature: cfg.llm.temperature },
    input: cfg.paths.inputFile ? path.basename(cfg.paths.inputFile) : null,
    aborted,
    stages: stageLog.map((s) => ({ id: s.id, ok: s.ok, ms: s.ms })),
    gates: { total: gateSummary.total, passed: gateSummary.passed },
    ledger: ledger.summary(),
  };
  if (ctx.gateCtx.metrics.get('input_sha256')) provenance.input_sha256 = ctx.gateCtx.metrics.get('input_sha256');

  const md = Rep.render(cfg, { before, after, d, gates: allGateResults, provenance });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const reportFile = Rep.writeReport(cfg, `update_${stamp}.md`, md);

  L.info('');
  L.info('-'.repeat(72));
  if (aborted) L.err(`stopped: ${aborted}`);
  else L.ok(`done: nodes ${d.delta.nodes >= 0 ? '+' : ''}${d.delta.nodes}, edges ${d.delta.edges >= 0 ? '+' : ''}${d.delta.edges}, evidence ${d.delta.evidence >= 0 ? '+' : ''}${d.delta.evidence}`);
  const ls = ledger.summary();
  if (ls.calls) {
    const cost = client.estimateCost();
    L.info(`model calls ${ls.calls} (ok ${ls.ok} / failed ${ls.failed})`
      + (cost !== null ? `, estimated cost ${cost.toFixed(4)}` : '')
      + `; tokens in ${ls.tokensIn} / out ${ls.tokensOut}`);
  }
  L.info(`change report: ${path.relative(cfg.absRoot, reportFile)}`);
  L.info(`gates: ${gateSummary.passed}/${gateSummary.total} passed`);
  L.info('-'.repeat(72));

  return { aborted, gateSummary, stageLog, reportFile, provenance, delta: d.delta };
}

/* ------------------------------------------------------------------ gates only */

export function runGatesOnly(cfg) {
  const ctx = makeContext(cfg);
  const all = [
    ...cfg.order.flatMap((s) => (s.gates || []).map((g) => ({ g, where: `stage ${s.id}` }))),
    ...Object.entries(cfg.layerGates || {}).flatMap(([layer, gs]) =>
      (gs || []).map((g) => ({ g, where: `layer ${layer}` }))),
  ];
  const results = [];
  let lastWhere = null;
  for (const { g, where } of all) {
    if (where !== lastWhere) { L.info(`[${where}]`); lastWhere = where; }
    const r = evaluateGates([g], ctx)[0];
    results.push({ ...r, where });
    L.info(`  ${r.pass ? color.green('✓') : color.red('✗')} ${String(r.name).padEnd(28)} ${r.describe}${r.detail ? ' - ' + r.detail : ''}`);
  }
  const s = summarize(results);
  L.info('');
  L.info(s.failed.length ? color.red(`${s.failed.length} gate(s) failed`) : color.green('all gates passed'));
  return s;
}

export function snapshotOnly(cfg) {
  const snap = Rep.snapshot(cfg);
  ensureDir(cfg.paths.stagingDir);
  const file = path.join(cfg.paths.stagingDir, `snapshot_${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({
    takenAt: snap.takenAt,
    nodes: [...snap.nodes.values()],
    edges: [...snap.edges.values()],
    nEvidence: snap.nEvidence,
  }), 'utf8');
  L.ok(`snapshot: ${path.relative(cfg.absRoot, file)} (${snap.nodes.size} nodes / ${snap.edges.size} edges / ${snap.nEvidence} evidence)`);
  return file;
}
