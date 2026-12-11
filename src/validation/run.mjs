// Run the four arms with one or more model routes.
//
// The mock route is a plumbing test: it returns a deterministic letter from
// the prompt hash, so its accuracy is ~20% by construction. It exists to prove
// that the harness, the parser and the scorer work offline. It is NOT a model
// and its numbers must never be reported as a result.

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, writeJson, readJsonl, pool, hash32, log as L } from '../util.mjs';
import { LLMClient } from '../llm/client.mjs';

const LETTERS = ['A', 'B', 'C', 'D', 'E'];

export function parseAnswer(text) {
  const s = String(text || '');
  const m = /Answer\s*[:：]\s*\(?([A-E])\)?/i.exec(s);
  if (m) return m[1].toUpperCase();
  const all = [...s.matchAll(/\b([A-E])\b/g)];
  return all.length ? all[all.length - 1][1].toUpperCase() : null;
}

function mockAnswer(key) {
  // Same key for all four arms of an item, so the mock cannot manufacture an
  // arm difference. This is a plumbing test, not a simulated model.
  return LETTERS[hash32(key) % LETTERS.length];
}

function clientsFor(cfg) {
  const models = cfg.validation?.models;
  if (Array.isArray(models) && models.length) {
    return models.map((m, i) => ({
      label: m.label || m.model || `model-${i + 1}`,
      provider: m.provider || cfg.llm.provider,
      model: m.model || cfg.llm.model,
      apiKeyEnv: m.apiKeyEnv || cfg.llm.apiKeyEnv,
      baseUrlEnv: m.baseUrlEnv || cfg.llm.baseUrlEnv,
      baseUrl: m.baseUrl || cfg.llm.baseUrl,
    }));
  }
  return [{
    label: cfg.llm.model,
    provider: cfg.llm.provider,
    model: cfg.llm.model,
    apiKeyEnv: cfg.llm.apiKeyEnv,
    baseUrlEnv: cfg.llm.baseUrlEnv,
    baseUrl: cfg.llm.baseUrl,
  }];
}

function clientFor(cfg, spec) {
  const local = {
    ...cfg,
    llm: {
      ...cfg.llm,
      provider: spec.provider,
      model: spec.model,
      apiKeyEnv: spec.apiKeyEnv,
      baseUrlEnv: spec.baseUrlEnv,
      baseUrl: spec.baseUrl,
    },
  };
  return new LLMClient({ cfg: local });
}

export async function runArms(cfg) {
  const v = cfg.validation || {};
  const dir = v.outDir || cfg.layerDir('V');
  const armsFile = path.join(dir, 'arms.jsonl');
  if (!fs.existsSync(armsFile)) throw new Error(`arms not built: ${armsFile} (run validate arms first)`);
  const arms = readJsonl(armsFile);
  ensureDir(dir);

  const outputs = [];
  for (const spec of clientsFor(cfg)) {
    const client = clientFor(cfg, spec);
    if (!client.credentialsReady()) throw new Error(`model ${spec.label}: ${client.credentialHint()}`);
    const armNames = v.arms || ['A', 'E', 'G', 'K'];
    const jobs = [];
    for (const item of arms) {
      for (const arm of armNames) jobs.push({ item, arm, prompt: item.prompts[arm] });
    }

    L.info(`  ${spec.label}: ${jobs.length} prompts (${arms.length} items x ${armNames.length} arms)`);
    const t0 = Date.now();
    const answers = await pool(jobs, async (job) => {
      if (spec.provider === 'mock') {
        const a = mockAnswer(job.item.id);
        return { answer: a, raw: `Answer: ${a}` };
      }
      const text = await client.complete({
        system: 'You are a careful thoracic oncologist. Follow the output format exactly.',
        user: job.prompt,
        stage: 'v_run',
        json: false,
        meta: { model: spec.label, arm: job.arm, item: job.item.id },
      });
      return { answer: parseAnswer(text), raw: text };
    }, cfg.llm.concurrency);

    const byId = new Map();
    let missing = 0;
    jobs.forEach((job, i) => {
      if (!byId.has(job.item.id)) {
        byId.set(job.item.id, {
          id: job.item.id, correct: job.item.correct, category: job.item.category,
          answers: {}, raws: {},
        });
      }
      const rec = answers[i] || {};
      if (!rec.answer) missing++;
      byId.get(job.item.id).answers[job.arm] = rec.answer || null;
      byId.get(job.item.id).raws[job.arm] = rec.raw || '';
    });

    const items = [...byId.values()].map((x) => {
      const ok = {};
      for (const arm of armNames) ok[arm] = x.answers[arm] === x.correct;
      return { ...x, ok };
    });

    const out = {
      generated_at: new Date().toISOString(),
      model: { label: spec.label, provider: spec.provider, model: spec.model },
      arms: armNames,
      n_items: items.length,
      missing_answers: missing,
      seconds: +((Date.now() - t0) / 1000).toFixed(2),
      items,
    };
    const file = path.join(dir, `results_${spec.label.replace(/[^A-Za-z0-9_.-]+/g, '-')}.json`);
    writeJson(file, out);
    outputs.push({ file, ...out.model, n_items: items.length, missing });
  }

  writeJson(path.join(dir, 'run_report.json'), {
    generated_at: new Date().toISOString(),
    runs: outputs.map((o) => ({ model: o.label, file: path.basename(o.file), n_items: o.n_items, missing_answers: o.missing })),
  });
  return outputs;
}
