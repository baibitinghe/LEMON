#!/usr/bin/env node
// LEMON command line interface.

import path from 'node:path';
import { parseArgs, log as L, color, flag, exists } from './util.mjs';
import { loadConfig, ConfigError, LAYER_ORDER } from './config.mjs';
import { doctor, plan, runPipeline, runGatesOnly, snapshotOnly } from './orchestrator.mjs';
import { BUILTIN_STAGES } from './stages/index.mjs';
import { CHECK_TYPES } from './gates.mjs';
import { TOOL_VERSION } from './report.mjs';
import { runValidationCommand } from './validation/index.mjs';

const USAGE = `
${color.bold('lemon')} v${TOOL_VERSION} - contract-driven, evidence-traceable knowledge graphs

${color.bold('Usage')}
  lemon <command> [options]

${color.bold('Commands')}
  doctor      preflight: Node, paths, bundle, model credentials, gates
  plan        print the ordered pipeline and its gates
  run         execute the pipeline (full or incremental)
  gates       evaluate acceptance gates only; no stage, no model call
  snapshot    write a snapshot of the current graph
  stages      list built-in stages, gate types and layer order
  validate    run a case-based validation sub-command (see below)
  help        this text

${color.bold('Options')}
  --config <file>        config file (.json or .mjs), default configs/demo.json
  --input  <file>        bibliography export (.csv / .jsonl), for incremental runs
  --dry-run              print the plan; no stage, no API, no artefact
  --continue-on-fail     keep going when a gate fails (default: stop)

${color.bold('Validation sub-commands')}
  lemon validate bank      check a question bank and compute static baselines
  lemon validate arms      build A / E / G / K prompts from the bank and graph
  lemon validate run       answer the prompts with the configured model(s)
  lemon validate score     accuracy, paired McNemar, Wilson intervals
  lemon validate inject    fabricated-evidence injection and detection
  lemon validate nli       blinded entailment audit of assertion/source pairs
  lemon validate citations Crossref resolvability of cited DOIs

${color.bold('Examples')}
  lemon doctor --config configs/demo.json
  lemon run    --config configs/demo.json
  lemon run    --config configs/lci-kg.example.json --input new-export.csv
  lemon validate arms  --config configs/validation.demo.json
  lemon validate run   --config configs/validation.demo.json
  lemon validate score --config configs/validation.demo.json
`;

async function main() {
  const args = parseArgs();
  const cmd = args._[0] || 'help';
  const configPath = args.config || path.join('configs', 'demo.json');

  if (cmd === 'help' || flag(args.help)) { L.info(USAGE); return 0; }
  if (cmd === 'version' || flag(args.version)) { L.info(`lemon-framework ${TOOL_VERSION}`); return 0; }

  if (cmd === 'stages') {
    L.info(color.bold('Built-in stages (kind=builtin)\n'));
    const desc = {
      a1_ingest: 'A1 ingest bibliography -> records',
      a2_screen: 'A2 rule-based screening with attributed exclusions',
      a3_fetch: 'A3 full-text availability; failures routed to manual recovery',
      a5_corpus: 'A5 corpus finalisation and section-aware chunking',
      b1_bibliometrics: 'B1 bibliometrics (reference implementation)',
      b2_topics: 'B2 topic discovery (reference implementation)',
      b3_modules: 'B3 topic -> module derivation plus M5 guideline subset',
      b4_ontology: 'B4 ontology/contract validation and module assignment',
      l1_plan: 'L1 contract routing and call-volume estimate',
      l2_extract: 'L2 contract-driven extraction (the only corpus-scale model layer)',
      l3_validate: 'L3 evidence grounding, adjudication and rejection ledger',
      l4_materialise: 'L4 aggregation, Beta tiers, conflict flags, evidence ledger',
    };
    for (const k of Object.keys(BUILTIN_STAGES)) L.info(`  ${k.padEnd(18)} ${desc[k] || ''}`);
    L.info('');
    L.info(color.bold('Stage kinds\n'));
    L.info('  builtin   framework reference implementation (offline capable)');
    L.info('  command   external script; framework injects env vars and gates');
    L.info('  human     worklist -> decision ledger -> unresolved items block');
    L.info('');
    L.info(color.bold('Gate types (kind=gate.type)\n'));
    for (const t of CHECK_TYPES) L.info(`  ${t}`);
    L.info('');
    L.info('Layer order: ' + LAYER_ORDER.join(' -> '));
    return 0;
  }

  if (!exists(configPath)) {
    L.err(`config not found: ${configPath}`);
    L.dim('  start from: cp configs/demo.json configs/mine.json');
    return 2;
  }

  let cfg;
  try {
    cfg = await loadConfig(configPath);
  } catch (e) {
    if (e instanceof ConfigError) { L.err(e.message); return 2; }
    throw e;
  }

  switch (cmd) {
    case 'doctor': {
      L.info(color.bold(`Preflight: ${cfg.name}`));
      L.info(`Config: ${path.resolve(configPath)}`);
      L.info('');
      const { issues, notes } = await doctor(cfg, args);
      notes.forEach((n) => L.info(`  ${color.dim('·')} ${n}`));
      if (issues.length) {
        L.info('');
        issues.forEach((i) => L.err(i));
        L.info('');
        L.err(`preflight failed (${issues.length} issue(s))`);
        return 1;
      }
      L.info('');
      L.ok('preflight passed');
      return 0;
    }

    case 'plan':
      L.info(plan(cfg));
      return 0;

    case 'run': {
      const r = await runPipeline(cfg, args);
      return r.aborted ? 1 : 0;
    }

    case 'gates': {
      const s = runGatesOnly(cfg);
      return s.failed.length ? 1 : 0;
    }

    case 'snapshot':
      snapshotOnly(cfg);
      return 0;

    case 'validate':
      return runValidationCommand(cfg, args);

    default:
      L.err(`unknown command: ${cmd}`);
      L.info(USAGE);
      return 2;
  }
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((e) => {
    L.err(e && e.stack ? e.stack : String(e));
    process.exit(1);
  });
