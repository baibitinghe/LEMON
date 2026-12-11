// Configuration loading and validation.
//
// A config answers three questions:
//   1) where the inputs and artefacts live          (paths)
//   2) which model is called, and on what ledger    (llm, extraction)
//   3) which stages run, in which order, with what  (pipeline, layerGates)
//
// Design constraint: a stage is either a built-in implementation, a human
// decision point, or an arbitrary external command. The framework never
// rewrites the command; it only supplies ordered execution, gates and a ledger.

import path from 'node:path';
import { readJson, exists, resolveFrom } from './util.mjs';

export class ConfigError extends Error {}

/** Canonical layer order. The three paper layers map onto these codes. */
export const LAYER_ORDER = [
  // Literature Acquisition Layer
  'A1', 'A2', 'A3', 'A4', 'A5',
  // Domain Characterisation Layer
  'B1', 'B2', 'B3', 'B4',
  // Multiagent Knowledge Construction Layer
  'L1', 'L2', 'L3', 'L4',
  // Case-based decision validation
  'V',
];

export const LAYER_GROUPS = {
  A: 'Literature Acquisition Layer',
  B: 'Domain Characterisation Layer',
  L: 'Multiagent Knowledge Construction Layer',
  V: 'Case-based Decision Validation',
};

const DEFAULT_SUB = {
  A1: 'A1_ingest',
  A2: 'A2_screen',
  A3: 'A3_fetch',
  A4: 'A4_recovery',
  A5: 'A5_corpus',
  B1: 'B1_bibliometrics',
  B2: 'B2_topics',
  B3: 'B3_modules',
  B4: 'B4_ontology',
  L1: 'L1_routing',
  L2: 'L2_extraction',
  L3: 'L3_validation',
  L4: 'L4_graph',
  V: 'V_validation',
};

export async function loadConfig(p) {
  if (!exists(p)) throw new ConfigError(`config not found: ${p}`);
  let raw;
  if (p.endsWith('.mjs') || p.endsWith('.js')) {
    const mod = await import('file://' + path.resolve(p).replace(/\\/g, '/'));
    raw = mod.default;
  } else {
    raw = readJson(p);
  }
  return validateConfig(raw, path.dirname(path.resolve(p)));
}

export function validateConfig(raw, configDir) {
  const errs = [];
  const cfg = JSON.parse(JSON.stringify(raw));

  if (!cfg.name) errs.push('missing name');
  cfg.root = cfg.root || '.';
  cfg.paths = cfg.paths || {};
  cfg.llm = cfg.llm || {};
  cfg.pipeline = cfg.pipeline || [];
  cfg.extraction = cfg.extraction || {};

  const root = resolveFrom(configDir, cfg.root);
  cfg.absRoot = root;
  cfg.configDir = configDir;

  const P = (p) => (p ? resolveFrom(root, p) : p);
  cfg.paths.inDir = P(cfg.paths.inDir || 'in');
  cfg.paths.outDir = P(cfg.paths.outDir || 'out');
  cfg.paths.stagingDir = P(cfg.paths.stagingDir || 'staging');
  cfg.paths.reportsDir = P(cfg.paths.reportsDir || 'reports');
  cfg.paths.inputFile = P(cfg.paths.inputFile);
  cfg.paths.assetsDir = P(cfg.paths.assetsDir || 'assets');

  cfg.paths.sub = { ...DEFAULT_SUB, ...(cfg.paths.sub || {}) };
  cfg.layerDir = (layer) => path.join(cfg.paths.outDir, cfg.paths.sub[layer] || layer);

  // Ontology bundle: the framework ships one, but any compatible bundle can
  // replace it without touching code.
  cfg.ontology = cfg.ontology || {};
  cfg.ontology.file = P(cfg.ontology.file || 'assets/ontology/ontology.json');
  cfg.ontology.contractsDir = P(cfg.ontology.contractsDir || 'assets/ontology/contracts');
  cfg.ontology.gazetteer = P(cfg.ontology.gazetteer || 'assets/gazetteer/gazetteer.jsonl');

  // LLM client
  cfg.llm.provider = cfg.llm.provider || 'openai';
  cfg.llm.model = cfg.llm.model || 'gpt-4o-mini';
  cfg.llm.concurrency = Number(cfg.llm.concurrency || 4);
  cfg.llm.maxRetries = Number(cfg.llm.maxRetries ?? 3);
  cfg.llm.timeoutMs = Number(cfg.llm.timeoutMs || 120000);
  cfg.llm.baseUrlEnv = cfg.llm.baseUrlEnv || 'LLM_BASE_URL';
  cfg.llm.apiKeyEnv = cfg.llm.apiKeyEnv || 'LLM_API_KEY';
  cfg.llm.temperature = cfg.llm.temperature ?? 0;
  cfg.llm.maxTokens = cfg.llm.maxTokens ?? 4096;
  cfg.llm.ledger = cfg.llm.ledger || 'staging/llm_ledger.jsonl';
  cfg.llm.ledgerAbs = resolveFrom(root, cfg.llm.ledger);
  cfg.llm.priceInPer1k = Number(cfg.llm.priceInPer1k || 0);
  cfg.llm.priceOutPer1k = Number(cfg.llm.priceOutPer1k || 0);

  // Extraction knobs. Defaults are the values used for the frozen LCI-KG run.
  const X = cfg.extraction;
  X.maxTextChars = Number(X.maxTextChars || 6000);
  X.maxTermsPerSide = Number(X.maxTermsPerSide || 18);
  X.maxContractsPerChunk = Number(X.maxContractsPerChunk || 6);
  X.maxTermDfFrac = Number(X.maxTermDfFrac ?? 0.12);
  X.gazetteerNPapers = Number(X.gazetteerNPapers || 0);
  X.maxChunks = Number(X.maxChunks || 0);
  X.maxCalls = Number(X.maxCalls || 0);

  // Module definitions. M5 is the guideline part and overlaps M1-M4 by design.
  // Case-based validation (separate from graph construction)
  cfg.validation = cfg.validation || {};
  cfg.validation.outDir = P(cfg.validation.outDir || 'out/V_validation');
  cfg.validation.bank = P(cfg.validation.bank);
  cfg.validation.records = P(cfg.validation.records);
  cfg.validation.chunks = P(cfg.validation.chunks);
  cfg.validation.nliPairs = P(cfg.validation.nliPairs);
  cfg.validation.nliControls = P(cfg.validation.nliControls);
  cfg.validation.arms = cfg.validation.arms || ['A', 'E', 'G', 'K'];

  cfg.modules = cfg.modules || [
    { id: 'M1', label: 'Imaging diagnosis and interventional sampling' },
    { id: 'M2', label: 'Therapy, molecular typing and immune toxicity' },
    { id: 'M3', label: 'Infectious and inflammatory mimics' },
    { id: 'M4', label: 'Morphology, vascular and rare lesions' },
    { id: 'M5', label: 'Curated guideline layer' },
  ];

  if (!Array.isArray(cfg.pipeline) || cfg.pipeline.length === 0) {
    errs.push('pipeline is empty');
  }

  const seen = new Set();
  cfg.pipeline.forEach((s, i) => {
    const where = `pipeline[${i}]`;
    if (!s.id) errs.push(`${where} missing id`);
    if (seen.has(s.id)) errs.push(`${where} duplicate id: ${s.id}`);
    seen.add(s.id);
    if (!s.layer) errs.push(`${where} missing layer`);
    else if (!LAYER_ORDER.includes(s.layer)) errs.push(`${where} invalid layer: ${s.layer}`);
    if (!s.kind) s.kind = 'command';
    if (!['builtin', 'command', 'human'].includes(s.kind)) {
      errs.push(`${where} invalid kind: ${s.kind} (builtin / command / human)`);
    }
    if (s.kind === 'command' && !s.command) errs.push(`${where} kind=command but command is missing`);
    if (s.kind === 'builtin' && !s.builtin) errs.push(`${where} kind=builtin but builtin is missing`);
    if (s.kind === 'human') {
      const pol = s.onUndecided || 'block';
      if (!['block', 'warn', 'auto'].includes(pol)) {
        errs.push(`${where} onUndecided must be block / warn / auto`);
      }
      if (pol === 'auto' && !s._allowAuto) {
        errs.push(`${where} onUndecided=auto silently closes every open item; set "_allowAuto": true to confirm this is deliberate (demo/CI only)`);
      }
    }
    s.needsModel = !!s.needsModel;
    s.gates = s.gates || [];
  });

  cfg.layerGates = cfg.layerGates || {};

  if (errs.length) throw new ConfigError('invalid config:\n  - ' + errs.join('\n  - '));

  cfg.order = [...cfg.pipeline].sort(
    (a, b) => LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer)
  );
  return cfg;
}
