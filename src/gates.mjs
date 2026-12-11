// Acceptance gates.
//
// A gate is a machine-decidable statement about an artefact. If any gate
// fails, the run stops by default: an invalid graph is never promoted into
// the output directory as if it were finished.
//
// The framework's central gate is `verbatim`: every retained evidence span
// must occur, character for character, in the chunk it claims to come from.
// A paraphrase is not an audit trail.

import path from 'node:path';
import fs from 'node:fs';
import { exists, readJsonl, countLines, fmtPct } from './util.mjs';

const CHECKS = {
  exists: {
    describe: (g) => `file exists: ${g.file}`,
    run: (g, ctx) => {
      const p = ctx.resolve(g);
      return { pass: exists(p), detail: exists(p) ? 'present' : 'missing' };
    },
  },

  minRows: {
    describe: (g) => `${g.file} has >= ${g.min} rows`,
    run: (g, ctx) => {
      const n = countLines(ctx.resolve(g));
      return { pass: n >= g.min, detail: `${n} rows (gate ${g.min})` };
    },
  },

  fieldRate: {
    describe: (g) => `${g.file}: field ${g.field} present in >= ${fmtPct(g.min)} of rows`,
    run: (g, ctx) => {
      const rows = ctx.rows(g);
      if (!rows.length) {
        // allowEmpty is for universal statements ("every rejection carries a
        // reason"). With zero rejections the statement is vacuously true.
        return g.allowEmpty
          ? { pass: true, detail: 'no rows (vacuously true)' }
          : { pass: false, detail: 'no rows' };
      }
      const ok = rows.filter((r) => {
        const v = r[g.field];
        return v !== undefined && v !== null && v !== '';
      }).length;
      const rate = ok / rows.length;
      return { pass: rate >= g.min, detail: `${fmtPct(rate)} (${ok}/${rows.length})` };
    },
  },

  statusRate: {
    describe: (g) => `${g.file}: ${g.field}=${g.value} in >= ${fmtPct(g.min)} of rows`,
    run: (g, ctx) => {
      const rows = ctx.rows(g);
      if (!rows.length) return { pass: false, detail: 'no rows' };
      const hit = rows.filter((r) => String(r[g.field]) === String(g.value)).length;
      const rate = hit / rows.length;
      return { pass: rate >= g.min, detail: `${fmtPct(rate)} (${hit}/${rows.length})` };
    },
  },

  uniqueKeys: {
    describe: (g) => `${g.file}: key ${JSON.stringify(g.key)} is unique`,
    run: (g, ctx) => {
      const rows = ctx.rows(g);
      const set = new Set(rows.map((r) => g.key.map((k) => String(r[k] ?? '')).join('\u0001')));
      const dup = rows.length - set.size;
      return { pass: dup === 0, detail: `${rows.length} rows / ${set.size} unique keys` };
    },
  },

  sumIdentity: {
    describe: (g) => `${g.a} = ${g.b} + ${g.c}`,
    run: (g, ctx) => {
      const get = (name) => {
        const v = ctx.metric(name);
        return Number(v);
      };
      const [a, b, c] = [get(g.a), get(g.b), get(g.c)];
      const gap = Math.abs(a - (b + c));
      return { pass: gap <= (g.tolerance ?? 0), detail: `${a} vs ${b} + ${c} (gap ${gap})` };
    },
  },

  noDrop: {
    describe: (g) => `${g.file}: kept + rejected = entered, every rejection attributed`,
    run: (g, ctx) => {
      const kept = ctx.rows({ ...g, file: g.kept });
      const rej = ctx.rows({ ...g, file: g.rejected });
      const entered = Number(g.entered ?? kept.length + rej.length);
      const unattributed = rej.filter((r) => !r.reason && !r.reject_reason && !r.why).length;
      const pass = kept.length + rej.length === entered && unattributed === 0;
      return {
        pass,
        detail: `kept ${kept.length} + rejected ${rej.length} = ${kept.length + rej.length} (entered ${entered}); unattributed ${unattributed}`,
      };
    },
  },

  verbatim: {
    describe: (g) => `${g.file}: ${g.field} occurs verbatim in the source chunk for >= ${fmtPct(g.min)}`,
    run: (g, ctx) => {
      const rows = ctx.rows(g);
      if (!rows.length) return { pass: false, detail: 'no rows' };
      const chunks = ctx.chunkIndex();
      let hit = 0, checked = 0;
      for (const r of rows) {
        const span = r[g.field];
        if (!span) continue;
        checked++;
        const src = chunks.get(r[g.chunkIdField || 'chunk_id']);
        if (src !== undefined && src.includes(span)) hit++;
      }
      if (!checked) return { pass: true, detail: 'no rows to check (skipped)' };
      const rate = hit / checked;
      return { pass: rate >= g.min, detail: `${fmtPct(rate)} (${hit}/${checked})` };
    },
  },

  ratio: {
    describe: (g) => `${g.numerator} / ${g.denominator} >= ${fmtPct(g.min)}`,
    run: (g, ctx) => {
      const n = Number(ctx.metric(g.numerator));
      const d = Number(ctx.metric(g.denominator));
      if (!d) return { pass: false, detail: `${g.numerator}=${n}, ${g.denominator}=${d} (zero denominator)` };
      const r = n / d;
      return { pass: r >= g.min, detail: `${fmtPct(r)} (${n}/${d})` };
    },
  },

  jsonValue: {
    describe: (g) => `${g.file}: ${g.field} ${g.op || '<='} ${g.value}`,
    run: (g, ctx) => {
      const p = ctx.resolve(g);
      if (!exists(p)) return { pass: false, detail: 'file missing' };
      let j;
      try { j = JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch (e) { return { pass: false, detail: `JSON parse error: ${e.message}` }; }
      const v = String(g.field).split('.').reduce((o, k) => (o == null ? o : o[k]), j);
      const ops = {
        '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '==': (a, b) => a === b,
        '<': (a, b) => a < b, '>': (a, b) => a > b, '!=': (a, b) => a !== b,
      };
      const f = ops[g.op || '<='];
      const pass = !!f && f(Number(v), Number(g.value));
      return { pass, detail: `${g.field}=${v} (require ${g.op || '<='} ${g.value})` };
    },
  },
};

export const CHECK_TYPES = Object.keys(CHECKS);

export function makeContext(cfg) {
  const cache = new Map();
  return {
    cfg,
    resolve(g) {
      if (g.abs) return g.abs;
      if (g.layer) {
        const sub = cfg.paths.sub[g.layer] || g.layer;
        return path.join(cfg.paths.outDir, sub, g.file);
      }
      return path.join(cfg.absRoot, g.file);
    },
    rows(g) {
      const p = this.resolve(g);
      if (!cache.has(p)) cache.set(p, readJsonl(p));
      return cache.get(p);
    },
    chunkIndex() {
      if (!cache.has('__chunks')) {
        const p = path.join(cfg.paths.outDir, cfg.paths.sub.A5 || 'A5_corpus', 'chunks.jsonl');
        const m = new Map();
        for (const c of readJsonl(p)) if (c.chunk_id) m.set(c.chunk_id, c.text || '');
        cache.set('__chunks', m);
      }
      return cache.get('__chunks');
    },
    metrics: new Map(),
    metric(name) { return this.metrics.get(name) ?? 0; },
    setMetrics(obj) { for (const [k, v] of Object.entries(obj || {})) this.metrics.set(k, v); },
  };
}

export function evaluateGates(gates, ctx) {
  return gates.map((g) => {
    const impl = CHECKS[g.type];
    if (!impl) {
      return { name: g.name || g.type, pass: false, detail: `unknown check type: ${g.type}`, describe: g.type };
    }
    let r;
    try { r = impl.run(g, ctx); }
    catch (e) { r = { pass: false, detail: `error: ${e.message}` }; }
    return { name: g.name || g.type, pass: !!r.pass, detail: r.detail, describe: impl.describe(g) };
  });
}

export function printGates(results, log) {
  let allOk = true;
  for (const r of results) {
    if (!r.pass) allOk = false;
    log(`${r.pass ? '✓' : '✗'} ${String(r.name).padEnd(30)} ${r.describe || ''}${r.detail ? ' — ' + r.detail : ''}`);
  }
  return allOk;
}

export function summarize(results) {
  const failed = results.filter((r) => !r.pass);
  return { total: results.length, passed: results.length - failed.length, failed };
}
