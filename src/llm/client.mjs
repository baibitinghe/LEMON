// Provider-agnostic LLM client.
//
// Two providers are supported:
//   openai  any OpenAI-compatible /chat/completions endpoint
//           (DeepSeek, Qwen/DashScope, GLM, vLLM, Ollama, ...)
//   mock    deterministic, offline, evidence-grounded. It is not a language
//           model: it locates a sentence that contains both candidate endpoints
//           and returns that sentence as evidence_span. The point of the mock
//           backend is to exercise the *contract* (verbatim grounding) end to
//           end in CI, not to produce scientific results.
//
// Keys are read from environment variables only. They are never accepted from
// a config file and never written to an artefact.

import { pool, sleep, sha256Text, normalizeTerm, sentenceSpans } from '../util.mjs';
import { Ledger } from './ledger.mjs';

export class LLMError extends Error {}

const ASSERTIVE = /\b(assert|state[sd]?|show(?:s|ed)?|demonstrat\w*|report(?:s|ed)?|indicat\w+|confirm\w*|establish\w*|found|reveal\w*|prove[sd]?|treat(?:s|ed)?|improv\w*|predict(?:s|ed)?|recommend\w*|support(?:s|ed)?|associated|correlat\w*)\b/i;
const NUMERIC = /\b\d+(?:\.\d+)?\s*(?:%|mm|cm|months?|days?|years?|Gy|mg|ml|patients?|cases?)\b/i;

function quoted(line) {
  return [...String(line || '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function section(text, startRe, endRes) {
  const m = startRe.exec(text);
  if (!m) return '';
  const rest = text.slice(m.index + m[0].length);
  for (const end of endRes) {
    const e = end.exec(rest);
    if (e) return rest.slice(0, e.index);
  }
  return rest;
}

/**
 * Deterministic, contract-aware mock.
 * Returns a JSON object string shaped like the extraction contract expects.
 */
export function mockExtraction({ user }) {
  const isGuideline = /"recommendations"\s*:/.test(user);
  const passage = (/PASSAGE[^\n]*\n"""\n([\s\S]*?)\n"""/.exec(user) || [])[1] || '';

  const headLine = (/Candidate head entities[^\n]*:\s*([^\n]*)/.exec(user) || [])[1] || '';
  const tailLine = (/Candidate tail entities[^\n]*:\s*([^\n]*)/.exec(user) || [])[1] || '';
  const diseaseLine = (/Candidate disease entities[^\n]*:\s*([^\n]*)/.exec(user) || [])[1] || '';
  const treatmentLine = (/Candidate treatment entities[^\n]*:\s*([^\n]*)/.exec(user) || [])[1] || '';

  const heads = quoted(isGuideline ? diseaseLine : headLine);
  const tails = quoted(isGuideline ? treatmentLine : tailLine);
  if (!passage || !heads.length || !tails.length) {
    return JSON.stringify(isGuideline ? { recommendations: [] } : { assertions: [] });
  }

  let chosen = null;
  for (const s of sentenceSpans(passage)) {
    const n = normalizeTerm(s.text);
    if (n.length < 20) continue;
    const h = heads
      .filter((t) => n.includes(normalizeTerm(t)))
      .sort((a, b) => b.length - a.length)[0];
    const t = tails
      .filter((x) => n.includes(normalizeTerm(x)))
      .sort((a, b) => b.length - a.length)[0];
    if (h && t && normalizeTerm(h) !== normalizeTerm(t)) {
      chosen = { span: s.text, head: h, tail: t };
      break;
    }
  }
  if (!chosen) return JSON.stringify(isGuideline ? { recommendations: [] } : { assertions: [] });

  const certainty = NUMERIC.test(chosen.span) ? 'high' : 'medium';
  if (isGuideline) {
    return JSON.stringify({
      recommendations: [{
        disease: chosen.head,
        treatment: chosen.tail,
        line: null,
        stage: null,
        histology: null,
        marker: null,
        strength: 'conditional',
        direction: 'conditional',
        evidence_span: chosen.span,
        rationale: 'guideline recommendation stated in the source sentence',
        certainty,
      }],
    });
  }

  const rel = (/RELATION:\s*([a-zA-Z_]+)/.exec(user) || [])[1] || 'associated_with';
  const judgement = ASSERTIVE.test(chosen.span) ? 'ASSERTED' : 'DISCUSSED';
  return JSON.stringify({
    assertions: [{
      head: chosen.head,
      tail: chosen.tail,
      judgement,
      evidence_span: chosen.span,
      rationale: judgement === 'ASSERTED'
        ? `${rel.replace(/_/g, ' ')}: relational claim in source sentence`
        : 'co-mention only; no relational claim',
      certainty,
      context_stage: null,
      context_histology: null,
      context_population: null,
      effect_direction: null,
      effect_size: null,
      effect_ci: null,
      effect_n: null,
    }],
  });
}

export class LLMClient {
  constructor({ cfg, ledger } = {}) {
    this.cfg = cfg.llm;
    this.ledger = ledger || new Ledger(cfg.llm.ledgerAbs);
    this.callCount = 0;
  }

  get provider() { return this.cfg.provider; }
  get model() { return this.cfg.model; }

  credentialsReady() {
    if (this.cfg.provider === 'mock') return true;
    return !!process.env[this.cfg.apiKeyEnv];
  }

  credentialHint() {
    if (this.cfg.provider === 'mock') return '(mock provider needs no key)';
    return `set ${this.cfg.apiKeyEnv} in the environment`;
  }

  async complete({ system, user, stage = '-', meta = {}, json = true }) {
    const t0 = Date.now();
    let lastErr = null;
    const digest = sha256Text(`${system || ''}\u0000${user || ''}`).slice(0, 16);

    for (let attempt = 0; attempt <= this.cfg.maxRetries; attempt++) {
      try {
        let r;
        if (this.cfg.provider === 'mock') {
          r = {
            text: mockExtraction({ system, user }),
            tokensIn: Math.ceil(((system || '').length + (user || '').length) / 4),
            tokensOut: 120,
            model: 'mock-1',
          };
        } else {
          r = await this._callOpenAI({ system, user, json });
        }
        this.ledger.record({
          stage, provider: this.cfg.provider, model: r.model || this.cfg.model,
          attempt, ok: true, ms: Date.now() - t0,
          tokensIn: r.tokensIn || 0, tokensOut: r.tokensOut || 0,
          inputSha256: digest, ...meta,
        });
        this.callCount++;
        return r.text;
      } catch (e) {
        lastErr = e;
        if (attempt < this.cfg.maxRetries) await sleep(300 * 2 ** attempt);
      }
    }

    this.ledger.record({
      stage, provider: this.cfg.provider, model: this.cfg.model,
      ok: false, ms: Date.now() - t0, error: String(lastErr && lastErr.message),
      inputSha256: digest, ...meta,
    });
    throw new LLMError(`model call failed (stage=${stage}): ${lastErr && lastErr.message}`);
  }

  async completeMany(items, { concurrency } = {}) {
    return pool(
      items,
      (it, i) => this.complete({ ...it, meta: { ...(it.meta || {}), index: i } }),
      concurrency || this.cfg.concurrency
    );
  }

  async _callOpenAI({ system, user, json }) {
    const base = (process.env[this.cfg.baseUrlEnv] || this.cfg.baseUrl || '').replace(/\/+$/, '');
    const key = process.env[this.cfg.apiKeyEnv] || '';
    if (!base) throw new LLMError(`${this.cfg.baseUrlEnv} is not set (or llm.baseUrl is missing)`);
    if (!key) throw new LLMError(`${this.cfg.apiKeyEnv} is not set`);

    const body = {
      model: this.cfg.model,
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: user },
      ],
      temperature: this.cfg.temperature,
      max_tokens: this.cfg.maxTokens,
    };
    if (json) body.response_format = { type: 'json_object' };

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.timeoutMs);
    let res;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new LLMError(`HTTP ${res.status} ${txt.slice(0, 200)}`);
    }
    const j = await res.json();
    return {
      text: j?.choices?.[0]?.message?.content ?? '',
      tokensIn: j?.usage?.prompt_tokens || 0,
      tokensOut: j?.usage?.completion_tokens || 0,
      model: j?.model || this.cfg.model,
    };
  }

  estimateCost() {
    const s = this.ledger.summary();
    const pIn = this.cfg.priceInPer1k;
    const pOut = this.cfg.priceOutPer1k;
    if (!pIn && !pOut) return null;
    return (s.tokensIn / 1000) * pIn + (s.tokensOut / 1000) * pOut;
  }
}
