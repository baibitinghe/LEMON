// Incremental ingest.
//
// Deduplication keys are tried in order; a hit on any key means the record is
// already in the corpus. This matters because the same paper can arrive with a
// DOI, a Scopus EID, or only a title, depending on the export.
//
// Incremental work is confined to extraction (L2). Validation (L3) and
// materialisation (L4) always recompute over the merged corpus, so idempotence
// is structural rather than an extra mechanism.

import fs from 'node:fs';
import { exists, readJsonl, sha256File, normalizeTitle, parseCsv } from './util.mjs';

export function loadExistingKeys(cfg) {
  const rows = readJsonl(`${cfg.paths.outDir}/${cfg.paths.sub.A5}/papers.jsonl`);
  const keys = new Set();
  for (const r of rows) for (const k of keyOf(cfg, r)) keys.add(k);
  return { n: rows.length, keys };
}

export function keyOf(cfg, row) {
  const out = [];
  for (const field of cfg.dedupeKeys || ['doi', 'eid', 'title_norm']) {
    if (field === 'title_norm') {
      const t = pick(row, ['title', 'Title', 'Article Title', '标题']);
      if (t) out.push('t:' + normalizeTitle(t));
      continue;
    }
    const v = pick(row, [field, field.toUpperCase(), aliasOf(field)]);
    if (v) out.push(`${field}:${String(v).trim().toLowerCase()}`);
  }
  return out;
}

function aliasOf(field) {
  return {
    doi: 'DOI',
    eid: 'EID',
    pmid: 'PMID',
    title_norm: 'Title',
  }[field] || field;
}

function pick(row, names) {
  for (const n of names) {
    if (row[n] !== undefined && row[n] !== null && row[n] !== '') return row[n];
  }
  return null;
}

export function readExport(file) {
  if (!exists(file)) throw new Error(`input file not found: ${file}`);
  if (file.endsWith('.jsonl') || file.endsWith('.ndjson')) return readJsonl(file);
  if (file.endsWith('.csv')) return parseCsv(fs.readFileSync(file, 'utf8'));
  if (file.endsWith('.json')) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(j)) return j;
    if (Array.isArray(j.records)) return j.records;
    if (Array.isArray(j.items)) return j.items;
  }
  throw new Error(`unsupported input format (need .csv / .jsonl / .json): ${file}`);
}

export function fingerprint(file) {
  return { file, sha256: sha256File(file), bytes: fs.statSync(file).size };
}

export function diffNew(cfg, incoming, existing) {
  const fresh = [], skipped = [];
  const localSeen = new Set();
  for (const r of incoming) {
    const ks = keyOf(cfg, r);
    if (!ks.length) { skipped.push({ row: r, why: 'no dedupe key' }); continue; }
    const hit = ks.find((k) => existing.keys.has(k));
    if (hit) { skipped.push({ row: r, why: `already ingested (${hit.split(':')[0]})` }); continue; }
    const dupLocal = ks.find((k) => localSeen.has(k));
    if (dupLocal) { skipped.push({ row: r, why: `duplicate in this batch (${dupLocal.split(':')[0]})` }); continue; }
    ks.forEach((k) => localSeen.add(k));
    fresh.push(r);
  }
  return { fresh, skipped };
}
