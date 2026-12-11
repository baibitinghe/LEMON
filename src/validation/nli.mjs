// Blinded entailment audit of (assertion, cited source) pairs.
//
// The harness is generic: pairs come from a JSONL file with fields
// {id, assertion, source, arm}. A judge returns ENTAILS / NEUTRAL /
// CONTRADICTS. When provider=mock, the judge is a lexical heuristic and is
// marked as such; it tests the plumbing and the control logic, not a model's
// reasoning.

import fs from 'node:fs';
import path from 'node:path';
import { readJsonl, writeJson, tokenize } from '../util.mjs';
import { LLMClient } from '../llm/client.mjs';

const LABELS = ['ENTAILS', 'NEUTRAL', 'CONTRADICTS'];
const NEG = /\b(no|not|never|without|absent|negative|fail\w*|unlike|rather than)\b/i;

export function lexicalJudge(assertion, source) {
  const a = new Set(tokenize(assertion).filter((t) => t.length >= 4));
  const s = new Set(tokenize(source).filter((t) => t.length >= 4));
  if (!a.size || !s.size) return 'NEUTRAL';
  let hit = 0;
  for (const t of a) if (s.has(t)) hit++;
  const overlap = hit / a.size;
  const negA = NEG.test(assertion), negS = NEG.test(source);
  if (negA !== negS && overlap > 0.4) return 'CONTRADICTS';
  if (overlap >= 0.6) return 'ENTAILS';
  return 'NEUTRAL';
}

function judgePrompt(assertion, source) {
  return `You are a blinded natural-language-inference judge.\n\nASSERTION:\n"${assertion}"\n\nSOURCE:\n"${source}"\n\nReturn JSON only: {"label":"ENTAILS"|"NEUTRAL"|"CONTRADICTS","rationale":"<=20 words"}`;
}

async function judgeOne(client, assertion, source, meta = {}) {
  if (client.provider === 'mock') {
    return { label: lexicalJudge(assertion, source), rationale: 'lexical heuristic (mock judge)' };
  }
  const text = await client.complete({
    system: 'You are a careful, blinded NLI judge.',
    user: judgePrompt(assertion, source),
    stage: 'v_nli',
    json: true,
    meta,
  });
  try {
    const j = JSON.parse(text);
    const label = String(j.label || '').toUpperCase();
    return { label: LABELS.includes(label) ? label : 'NEUTRAL', rationale: String(j.rationale || '') };
  } catch {
    return { label: 'NEUTRAL', rationale: 'judge output unparseable; defaulted to NEUTRAL' };
  }
}

export async function runNli(cfg) {
  const v = cfg.validation || {};
  const dir = v.outDir || cfg.layerDir('V');
  const pairsFile = v.nliPairs;
  if (!pairsFile || !fs.existsSync(pairsFile)) throw new Error(`config.validation.nliPairs not found: ${pairsFile}`);
  const pairs = readJsonl(pairsFile);
  const client = new LLMClient({ cfg });

  const rows = [];
  for (const p of pairs) {
    const { label, rationale } = await judgeOne(client, p.assertion, p.source, { pair_id: p.id });
    rows.push({ ...p, label, rationale });
  }

  const byArm = {};
  for (const r of rows) {
    const arm = r.arm || 'unknown';
    byArm[arm] = byArm[arm] || { n: 0, ENTAILS: 0, NEUTRAL: 0, CONTRADICTS: 0 };
    byArm[arm].n++;
    byArm[arm][r.label]++;
  }
  for (const a of Object.values(byArm)) {
    a.contradiction_rate = +(a.CONTRADICTS / a.n).toFixed(4);
    a.entailment_rate = +(a.ENTAILS / a.n).toFixed(4);
  }

  // Optional known-label controls.
  let controls = null;
  if (v.nliControls && fs.existsSync(v.nliControls)) {
    const cs = readJsonl(v.nliControls);
    let hit = 0;
    for (const c of cs) {
      const { label } = await judgeOne(client, c.assertion || c.text || '', c.source || '', { control_id: c.id });
      if (label === c.gold) hit++;
    }
    controls = { n: cs.length, correct: hit, accuracy: cs.length ? +(hit / cs.length).toFixed(4) : null };
  }

  const report = {
    generated_at: new Date().toISOString(),
    judge: client.provider === 'mock' ? 'mock lexical judge (heuristic; not a model result)' : `${cfg.llm.provider}/${cfg.llm.model}`,
    n_pairs: rows.length,
    by_arm: byArm,
    controls,
  };
  writeJson(path.join(dir, 'nli_report.json'), report);
  fs.writeFileSync(path.join(dir, 'nli_labels.jsonl'),
    rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return report;
}
