// Four-arm prompt construction: A / E / G / K.
//
// A  closed book: case and options only
// E  irrelevant-context control: another case's matched block, length-matched
// G  unstructured guideline evidence: relevant records as raw text
// K  graph-structured guideline evidence: records grouped per option, with
//    applicability conditions marked as holding or not holding for this patient
//
// All four arms share the same header, question and output instruction. Only
// the evidence block differs, which is what makes the contrast interpretable.

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, writeJson, writeJsonl, readJsonl, tokenize, normalizeTerm, exists, hash32 } from '../util.mjs';
import { loadBank, normaliseItem } from './bank.mjs';

const HEADER = 'You are a thoracic oncologist. A multidisciplinary team asks you to assess the following real lung-cancer case.';
const FORMAT = 'Output only one option letter (A/B/C/D/E), with no explanation. Format: Answer: X';
const QUESTION = 'What is the most appropriate treatment strategy for this case?';
const PRE_K = '【Options, with patient-matched guideline retrieval】\nThe recommendations below were matched to this patient\'s recorded conditions. A recommendation counts as support only if every applicability condition it records holds for this patient; recommendations of the same class whose conditions do not hold are shown separately and are not support. Nothing here is an answer; you make the final choice.';
const PRE_G = '【Guideline passages】\nThe passages below were retrieved from the curated guideline layer. Nothing here is an answer; you make the final choice.';
const PRE_E = '【Options, with guideline retrieval】\nThe recommendations below were retrieved from the curated guideline layer and are shown in the same format as the patient-matched annotation. Nothing here is an answer; you make the final choice.';

const STOP = new Set(('the of and in for with on to a an is are was were be by as at from that this these those '
  + 'we our it its can may also not but or if than then there their they has have had been more most such which '
  + 'with without after before first line stage patients patient therapy treatment').split(/\s+/));

function toks(s) {
  return new Set(tokenize(s).filter((t) => t.length >= 4 && !STOP.has(t)));
}

function overlap(a, b) {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

function isEmpty(v) {
  return v === null || v === undefined || v === '' || String(v).toLowerCase() === 'unlabelled'
    || String(v).toLowerCase() === 'none';
}

export function conditionsHold(rec, profile) {
  for (const field of ['line', 'stage', 'histology', 'marker']) {
    if (isEmpty(rec[field])) continue;
    const want = normalizeTerm(rec[field]);
    const have = normalizeTerm(profile[field] || '');
    if (!have) return false;
    if (!have.includes(want) && !want.includes(have)) return false;
  }
  return true;
}

/**
 * Match an option to guideline records.
 * The matcher is deliberately simple and replaceable: it is the "strategy
 * class" step, not the evidence itself.
 */
export function matchRecords(records, optionText, profile) {
  const opt = toks(optionText);
  const scored = [];
  for (const r of records) {
    const rt = toks(`${r.treatment} ${r.disease || ''}`);
    const s = overlap(opt, rt);
    if (s > 0) scored.push({ rec: r, score: s });
  }
  scored.sort((a, b) => b.score - a.score || String(a.rec.treatment).localeCompare(String(b.rec.treatment)));
  const top = scored.slice(0, 12).map((x) => x.rec);
  return {
    held: top.filter((r) => conditionsHold(r, profile)),
    near: top.filter((r) => !conditionsHold(r, profile)),
    n: top.length,
  };
}

function conditionLine(r) {
  const parts = ['line', 'stage', 'histology', 'marker']
    .filter((f) => !isEmpty(r[f]))
    .map((f) => `${f}=${r[f]}`);
  return parts.length ? parts.join(' · ') : 'no recorded applicability conditions';
}

function renderRecord(r) {
  return `  § ${String(r.treatment).trim()}\n`
    + `     passage: "${String(r.evidence_span).replace(/\s+/g, ' ').trim()}"\n`
    + `     source: ${r.journal || 'unknown'} ${r.year || ''} · strength: ${r.strength || 'unlabelled'}\n`
    + `     recorded conditions: ${conditionLine(r)}`;
}

function renderKBlock(records, profile, options) {
  let s = '';
  for (const o of options) {
    s += `\n${o.letter}. ${o.text}\n`;
    const m = matchRecords(records, o.text, profile);
    s += '     [Guideline recommendations - patient-matched]\n';
    if (!m.n) {
      s += '       — no guideline recommendation matched this strategy class. No support and no exclusion can be reported for this option.\n';
      continue;
    }
    s += `       ${m.held.length} match every recorded condition of this patient:\n`;
    if (m.held.length) for (const r of m.held) s += renderRecord(r) + '\n       → every recorded condition matches this patient\n';
    else s += '       none matches every recorded condition of this patient.\n';
    if (m.near.length) {
      s += `       ${m.near.length} share the class but their conditions do NOT hold for this patient:\n`;
      for (const r of m.near) s += renderRecord(r) + '\n       → DOES NOT cover this patient\n';
    }
  }
  return s;
}

function renderGBlock(records, caseText, max = 8) {
  const ct = toks(`${caseText}`);
  const scored = records.map((r) => ({
    r,
    s: overlap(ct, toks(`${r.treatment} ${r.disease || ''} ${r.evidence_span || ''}`)),
  })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || String(a.r.treatment).localeCompare(String(b.r.treatment)))
    .slice(0, max);
  if (!scored.length) return '  (no guideline passage was retrieved for this case.)\n';
  return scored.map(({ r }, i) => `  ${i + 1}. "${String(r.evidence_span).replace(/\s+/g, ' ').trim()}"\n`
    + `     source: ${r.journal || 'unknown'} ${r.year || ''}\n`).join('');
}

function promptA(item) {
  return `${HEADER}\n\n【Case report】\n${item.case_text}\n\n【Question】${item.question || QUESTION}\n\n`
    + `【Options】\n${item.options.map((o) => `${o.letter}. ${o.text}`).join('\n')}\n\n${FORMAT}`;
}

function promptWith(item, pre, block, format = FORMAT) {
  return `${HEADER}\n\n【Case report】\n${item.case_text}\n\n【Question】${item.question || QUESTION}\n\n`
    + `${pre}\n${block}\n${format}`;
}

export function buildArms(items, records, { maxG = 8 } = {}) {
  const norm = items.map(normaliseItem);
  const kBlocks = norm.map((it) => renderKBlock(records, it.profile || {}, it.options));
  const out = [];

  for (let i = 0; i < norm.length; i++) {
    const it = norm[i];
    const A = promptA(it);
    const K = promptWith(it, PRE_K, kBlocks[i]);
    const G = promptWith(it, PRE_G, renderGBlock(records, `${it.case_text} ${it.question}`, maxG));

    // E: another item's matched block, chosen to be the closest in length.
    let other = (i + 1) % norm.length;
    let best = Infinity;
    for (let j = 0; j < norm.length; j++) {
      if (j === i) continue;
      const d = Math.abs(kBlocks[j].length - kBlocks[i].length);
      if (d < best) { best = d; other = j; }
    }
    const E = promptWith(it, PRE_E, kBlocks[other], FORMAT);

    out.push({
      id: it.id,
      category: it.category,
      case_text: it.case_text,
      options: it.options,
      correct: it.correct,
      profile: it.profile,
      prompts: { A, E, G, K },
      char_counts: { A: A.length, E: E.length, G: G.length, K: K.length },
    });
  }
  return out;
}

export function armsReport(arms) {
  const n = arms.length || 1;
  const mean = (k) => Math.round(arms.reduce((a, x) => a + x.char_counts[k], 0) / n);
  const m = { A: mean('A'), E: mean('E'), G: mean('G'), K: mean('K') };
  return {
    n: arms.length,
    mean_chars: m,
    G_K_diff_chars: Math.abs(m.G - m.K),
    G_K_diff_pct: m.K ? +(Math.abs(m.G - m.K) / m.K * 100).toFixed(2) : 0,
    E_K_diff_chars: Math.abs(m.E - m.K),
    E_K_diff_pct: m.K ? +(Math.abs(m.E - m.K) / m.K * 100).toFixed(2) : 0,
  };
}

export function writeArms(cfg) {
  const v = cfg.validation || {};
  const bankFile = v.bank;
  if (!bankFile) throw new Error('config.validation.bank is not set');
  const items = loadBank(bankFile);
  const recFile = v.records || path.join(cfg.layerDir('L3'), 'recommendations_validated.jsonl');
  const records = exists(recFile) ? readJsonl(recFile) : [];
  const arms = buildArms(items, records, { maxG: v.maxG || 8 });
  const dir = v.outDir || cfg.layerDir('V');
  ensureDir(dir);
  const file = path.join(dir, 'arms.jsonl');
  writeJsonl(file, arms);
  const report = { generated_at: new Date().toISOString(), bank: bankFile, records: recFile, n_records: records.length, ...armsReport(arms) };
  writeJson(path.join(dir, 'arms_report.json'), report);
  return { arms, report, file };
}
