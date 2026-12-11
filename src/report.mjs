// Change report: snapshot before -> snapshot after -> diff -> Markdown.
//
// The report carries the reproducibility credentials: input hash, model and
// parameters, pipeline definition, ledger summary. Without them a rerun is
// not reproducible even if every file is present.

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readJsonl, exists, fmtPct } from './util.mjs';

export const TOOL_VERSION = '0.1.0';

export function snapshot(cfg) {
  const dir = cfg.layerDir('L4');
  const nodes = new Map();
  const edges = new Map();
  for (const n of readJsonl(path.join(dir, 'nodes.jsonl'))) {
    nodes.set(n.node ?? n.id ?? n.name ?? JSON.stringify(n), n);
  }
  for (const e of readJsonl(path.join(dir, 'edges.jsonl'))) {
    edges.set(e.edge_id || [e.head, e.relation, e.tail].join('|'), e);
  }
  const ev = path.join(dir, 'evidence.jsonl');
  return {
    takenAt: new Date().toISOString(),
    nodes,
    edges,
    nEvidence: exists(ev) ? readJsonl(ev).length : 0,
  };
}

export function diff(before, after) {
  const addedEdges = [...after.edges.keys()].filter((k) => !before.edges.has(k));
  const removedEdges = [...before.edges.keys()].filter((k) => !after.edges.has(k));
  const changedEdges = [...after.edges.keys()].filter((k) => {
    const b = before.edges.get(k);
    return b && JSON.stringify(b) !== JSON.stringify(after.edges.get(k));
  });
  return {
    addedEdges,
    removedEdges,
    changedEdges,
    delta: {
      nodes: after.nodes.size - before.nodes.size,
      edges: after.edges.size - before.edges.size,
      evidence: after.nEvidence - before.nEvidence,
    },
    pct: {
      nodes: before.nodes.size ? (after.nodes.size - before.nodes.size) / before.nodes.size : 0,
      edges: before.edges.size ? (after.edges.size - before.edges.size) / before.edges.size : 0,
    },
  };
}

export function render(cfg, { before, after, d, gates, provenance }) {
  const L = [];
  const warnNodes = Math.abs(d.pct.nodes) > (cfg.report?.flagNodeDeltaPct ?? 5) / 100;
  const warnEdges = Math.abs(d.pct.edges) > (cfg.report?.flagEdgeDeltaPct ?? 5) / 100;

  L.push('# Knowledge graph update report');
  L.push('');
  L.push(`- Graph: \`${cfg.name}\``);
  L.push(`- Generated: ${after.takenAt}`);
  L.push(`- Tool: lemon-framework v${TOOL_VERSION}`);
  L.push('');

  L.push('## 1. Size change');
  L.push('');
  L.push('| Item | Before | After | Delta |');
  L.push('|---|---:|---:|---:|');
  const row = (name, a, b, dl) => L.push(`| ${name} | ${a} | ${b} | ${dl >= 0 ? '+' : ''}${dl} |`);
  row('Nodes', before.nodes.size, after.nodes.size, d.delta.nodes);
  row('Edges', before.edges.size, after.edges.size, d.delta.edges);
  row('Evidence records', before.nEvidence, after.nEvidence, d.delta.evidence);
  L.push('');
  if (warnNodes || warnEdges) {
    L.push(`> Net change exceeds the configured threshold (nodes ${fmtPct(d.pct.nodes)}, edges ${fmtPct(d.pct.edges)}). Manual review recommended.`);
    L.push('');
  }

  L.push('## 2. Edge changes');
  L.push('');
  L.push(`- Added: ${d.addedEdges.length}`);
  L.push(`- Removed: ${d.removedEdges.length}`);
  L.push(`- Changed: ${d.changedEdges.length}`);
  L.push('');
  const show = (title, arr) => {
    if (!arr.length) return;
    L.push(`**${title} (first ${Math.min(arr.length, 20)})**`);
    L.push('');
    arr.slice(0, 20).forEach((k) => L.push(`- \`${k}\``));
    if (arr.length > 20) L.push(`- ... ${arr.length - 20} more`);
    L.push('');
  };
  show('Added', d.addedEdges);
  show('Removed', d.removedEdges);
  show('Changed', d.changedEdges);

  if (gates && gates.length) {
    const failed = gates.filter((g) => !g.pass);
    L.push('## 3. Acceptance gates');
    L.push('');
    L.push('| Gate | Result | Measured |');
    L.push('|---|---|---|');
    for (const g of gates) L.push(`| ${g.name} | ${g.pass ? 'pass' : 'FAIL'} | ${g.detail || ''} |`);
    L.push('');
    if (failed.length) {
      L.push(`> ${failed.length} gate(s) failed (${failed.map((f) => f.name).join(', ')}). Artifacts were produced but must not be used as final.`);
      L.push('');
    }
  }

  L.push('## 4. Reproducibility credentials');
  L.push('');
  L.push('1. Input file (SHA-256 below).');
  L.push(`2. Ontology and gazetteer: \`${path.relative(cfg.absRoot, cfg.ontology.file)}\``);
  L.push(`3. Extraction contracts: \`${path.relative(cfg.absRoot, cfg.ontology.contractsDir)}\``);
  L.push(`4. Model and parameters: \`${cfg.llm.provider}\` / \`${cfg.llm.model}\` / temperature=${cfg.llm.temperature}`);
  L.push(`5. Tool version: v${TOOL_VERSION}`);
  L.push('');
  if (provenance) {
    L.push('```json');
    L.push(JSON.stringify(provenance, null, 2));
    L.push('```');
    L.push('');
  }
  return L.join('\n');
}

export function writeReport(cfg, filename, md) {
  ensureDir(cfg.paths.reportsDir);
  const f = path.join(cfg.paths.reportsDir, filename);
  fs.writeFileSync(f, md, 'utf8');
  return f;
}
