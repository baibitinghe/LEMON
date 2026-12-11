// Question-bank loading and static checks.
//
// A bank item is a case-based treatment question with five options. The
// validation design requires a fixed structure (one correct option, four
// pre-specified distractor types) because arm comparisons are only meaningful
// if every arm sees the same item.

import fs from 'node:fs';
import path from 'node:path';
import { readJsonl, readJson, writeJson, exists } from '../util.mjs';

export function loadBank(file) {
  if (!exists(file)) throw new Error(`question bank not found: ${file}`);
  if (file.endsWith('.jsonl') || file.endsWith('.ndjson')) return readJsonl(file);
  const j = readJson(file);
  return Array.isArray(j) ? j : (j.items || []);
}

export function normaliseItem(item, index) {
  const options = (item.options || []).map((o, i) => ({
    letter: o.letter || String.fromCharCode(65 + i),
    text: String(o.text || '').trim(),
    tag: o.tag || '',
  }));
  const tagged = options.find((o) => /correct/i.test(o.tag));
  const correct = String(item.correct || item.correct_letter || tagged?.letter || '').toUpperCase();
  return {
    id: item.id || item.qid || `Q${String(index + 1).padStart(3, '0')}`,
    category: item.category || item.decision_category || 'uncategorised',
    case_text: String(item.case_text || item.case || item.vignette || '').trim(),
    question: String(item.question || 'What is the most appropriate treatment strategy for this case?').trim(),
    options,
    correct,
    profile: item.profile || {},
  };
}

export function validateBank(items) {
  const errors = [];
  const seen = new Set();
  const letterCount = {};
  const categoryCount = {};
  let optionCountOk = 0;
  let oneCorrect = 0;

  items.forEach((raw, i) => {
    const it = normaliseItem(raw, i);
    if (seen.has(it.id)) errors.push(`${it.id}: duplicate item id`);
    seen.add(it.id);
    if (!it.case_text) errors.push(`${it.id}: empty case_text`);
    if (it.options.length !== 5) errors.push(`${it.id}: ${it.options.length} options (expected 5)`);
    else optionCountOk++;
    const letters = it.options.map((o) => o.letter);
    if (new Set(letters).size !== letters.length) errors.push(`${it.id}: duplicate option letters`);
    const nCorrect = it.options.filter((o) => /correct/i.test(o.tag)).length
      || (letters.includes(it.correct) ? 1 : 0);
    if (nCorrect !== 1) errors.push(`${it.id}: ${nCorrect} correct options (expected 1)`);
    else oneCorrect++;
    if (!letters.includes(it.correct)) errors.push(`${it.id}: correct letter ${it.correct} not among options`);
    letterCount[it.correct] = (letterCount[it.correct] || 0) + 1;
    categoryCount[it.category] = (categoryCount[it.category] || 0) + 1;
  });

  const n = items.length || 1;
  const maxShare = Math.max(0, ...Object.values(letterCount)) / n;
  // Chi-square against a uniform distribution over five positions.
  const expected = n / 5;
  const chi2 = ['A', 'B', 'C', 'D', 'E']
    .reduce((a, L) => a + ((letterCount[L] || 0) - expected) ** 2 / expected, 0);

  return {
    ok: errors.length === 0,
    errors,
    n: items.length,
    options_ok: optionCountOk,
    one_correct: oneCorrect,
    correct_letter_distribution: letterCount,
    category_distribution: categoryCount,
    best_fixed_option_baseline: +maxShare.toFixed(4),
    position_chi2: +chi2.toFixed(4),
    position_chi2_df: 4,
    position_chi2_critical_05: 9.4877,
    position_bias_detected: chi2 > 9.4877,
  };
}

export function bankReport(cfg) {
  const file = cfg.validation?.bank;
  if (!file) throw new Error('config.validation.bank is not set');
  const items = loadBank(file);
  const report = validateBank(items);
  const out = path.join(cfg.validation.outDir || cfg.layerDir('V'), 'bank_report.json');
  writeJson(out, { generated_at: new Date().toISOString(), file, ...report });
  return { items, report, out };
}
