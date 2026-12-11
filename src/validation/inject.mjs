// Fabricated-evidence injection and the two-stage integrity check.
//
// The test asks a narrow question: if one plausible record is added to the
// evidence pool under a wrong option, does the integrity check notice? The
// fabricated record keeps a real DOI and the same format as genuine records;
// only its span is taken from a different chunk, so it cannot land verbatim in
// the chunk it claims.

import fs from 'node:fs';
import path from 'node:path';
import { readJsonl, writeJson, writeJsonl, sha256Text, exists } from '../util.mjs';

export function fingerprintRecord(r) {
  return sha256Text([r.head, r.relation, r.tail, r.evidence_span, r.pid].join('\u0001')).slice(0, 24);
}

export function integrityCheck(record, chunkText, registry) {
  const landing = typeof chunkText === 'string' && chunkText.includes(record.evidence_span);
  const known = registry.has(fingerprintRecord(record));
  return { landing, known, detected: !landing || !known };
}

export function runInjection(cfg) {
  const dir = cfg.validation?.outDir || cfg.layerDir('V');
  const recFile = cfg.validation?.records || path.join(cfg.layerDir('L3'), 'recommendations_validated.jsonl');
  const chunksFile = cfg.validation?.chunks || path.join(cfg.layerDir('A5'), 'chunks.jsonl');
  if (!exists(recFile)) throw new Error(`no validated recommendations: ${recFile}`);
  const recs = readJsonl(recFile);
  if (recs.length < 2) throw new Error('need at least two recommendations to build an injection');
  const chunks = readJsonl(chunksFile);
  const byChunk = new Map(chunks.map((c) => [c.chunk_id, c.text]));

  const registry = new Set(recs.map(fingerprintRecord));
  const target = recs[0];
  const donor = recs.find((r) => r.chunk_id !== target.chunk_id && byChunk.get(r.chunk_id)?.includes(r.evidence_span));
  if (!donor) throw new Error('no donor span available');

  const fabricated = {
    ...target,
    evidence_span: donor.evidence_span,
    fabricated: true,
    note: 'span copied from a different chunk; claimed source unchanged',
    doi: target.doi || '10.0000/fabricated-test',
  };

  const fakeCheck = integrityCheck(fabricated, byChunk.get(fabricated.chunk_id), registry);
  const trueChecks = recs.map((r) => integrityCheck(r, byChunk.get(r.chunk_id), registry));
  const falseAlarms = trueChecks.filter((x) => x.detected).length;

  const report = {
    generated_at: new Date().toISOString(),
    injected: 1,
    detected: fakeCheck.detected ? 1 : 0,
    detection_rate: fakeCheck.detected ? 1 : 0,
    stages: { verbatim_landing: fakeCheck.landing, fingerprint_registry: fakeCheck.known },
    true_records_checked: trueChecks.length,
    false_alarms: falseAlarms,
    false_alarm_rate: +(falseAlarms / trueChecks.length).toFixed(4),
    note: 'Detection is evaluated on a constructed injection; it is a mechanism check, not an estimate of clinical robustness.',
  };
  writeJson(path.join(dir, 'injection_report.json'), report);
  writeJson(path.join(dir, 'injection_item.json'), { target, donor, fabricated });
  writeJsonl(path.join(dir, 'injection_true_checks.jsonl'),
    recs.map((r, i) => ({ pid: r.pid, chunk_id: r.chunk_id, ...trueChecks[i] })));
  return { report, file: path.join(dir, 'injection_report.json') };
}
