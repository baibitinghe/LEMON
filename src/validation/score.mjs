// Scoring for the four-arm contrast.
//
// Accuracy is reported per arm; the primary contrast is paired (same item,
// K vs A). McNemar's exact test is used on the discordant pairs, and Wilson
// intervals are reported for proportions. No p-value is treated as a precise
// effect estimate: the design is a single run per provider.

import fs from 'node:fs';
import path from 'node:path';
import { writeJson, log as L, fmtPct } from '../util.mjs';

export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n;
  const den = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / den;
  const half = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / den;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

function logChoose(n, k) {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}

/** Exact two-sided McNemar (binomial test on discordant pairs). */
export function mcnemarExact(b, c) {
  const n = b + c;
  if (!n) return 1;
  const kmin = Math.min(b, c);
  let tail = 0;
  for (let k = 0; k <= kmin; k++) tail += Math.exp(logChoose(n, k) + n * Math.log(0.5));
  return Math.min(1, 2 * tail);
}

export function paired(items, x, y) {
  let b = 0, c = 0;
  for (const it of items) {
    const ox = it.ok?.[x] === true;
    const oy = it.ok?.[y] === true;
    if (ox && !oy) b++;
    else if (!ox && oy) c++;
  }
  return { b, c, p: mcnemarExact(b, c) };
}

export function scoreModel(result, arms = ['A', 'E', 'G', 'K']) {
  const items = result.items;
  const n = items.length;
  const acc = {};
  for (const a of arms) {
    const answered = items.filter((it) => it.answers?.[a] !== null && it.answers?.[a] !== undefined);
    const ok = answered.filter((it) => it.ok?.[a]).length;
    const [lo, hi] = wilson(ok, answered.length || 1);
    acc[a] = {
      n: answered.length,
      correct: ok,
      accuracy: answered.length ? +(ok / answered.length).toFixed(4) : null,
      wilson95: [+lo.toFixed(4), +hi.toFixed(4)],
    };
  }
  const pairs = {};
  for (const [x, y] of [['K', 'A'], ['K', 'E'], ['K', 'G'], ['G', 'A'], ['E', 'A']]) {
    if (!acc[x] || !acc[y] || acc[x].accuracy === null || acc[y].accuracy === null) continue;
    const m = paired(items, x, y);
    pairs[`${x}-${y}`] = {
      diff_pp: +((acc[x].accuracy - acc[y].accuracy) * 100).toFixed(2),
      discordant_xy: m.b,
      discordant_yx: m.c,
      p_exact: +m.p.toFixed(6),
      identity_ok: Math.abs((m.b - m.c) / n - (acc[x].accuracy - acc[y].accuracy)) < 0.005,
    };
  }

  const categories = {};
  for (const it of items) {
    const c = it.category || 'uncategorised';
    categories[c] = categories[c] || { n: 0 };
    categories[c].n++;
    for (const a of arms) {
      const answered = it.answers?.[a] !== null && it.answers?.[a] !== undefined;
      categories[c][`${a}_n`] = (categories[c][`${a}_n`] || 0) + (answered ? 1 : 0);
      categories[c][`${a}_ok`] = (categories[c][`${a}_ok`] || 0) + (answered && it.ok?.[a] ? 1 : 0);
    }
  }
  for (const c of Object.values(categories)) {
    for (const a of arms) {
      c[`${a}_acc`] = c[`${a}_n`] ? +(c[`${a}_ok`] / c[`${a}_n`]).toFixed(4) : null;
    }
  }

  return { model: result.model, n_items: n, accuracy: acc, pairs, categories };
}

export function scoreAll(cfg) {
  const dir = cfg.validation?.outDir || cfg.layerDir('V');
  const files = fs.readdirSync(dir).filter((f) => /^results_.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error(`no results_*.json in ${dir} (run validate run first)`);
  const models = files.map((f) => scoreModel(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))));
  const report = { generated_at: new Date().toISOString(), arms: ['A', 'E', 'G', 'K'], models };

  writeJson(path.join(dir, 'score_report.json'), report);

  const Lm = [];
  Lm.push('# Four-arm score report');
  Lm.push('');
  Lm.push('| Model | n | A | E | G | K | K−A (pp) | McNemar p |');
  Lm.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const m of models) {
    const a = m.accuracy;
    const p = m.pairs['K-A'];
    Lm.push(`| ${m.model.label} | ${m.n_items} | ${pct(a.A.accuracy)} | ${pct(a.E.accuracy)} | ${pct(a.G.accuracy)} | ${pct(a.K.accuracy)} | ${p ? fmtSigned(p.diff_pp) : '—'} | ${p ? p.p_exact : '—'} |`);
  }
  Lm.push('');
  Lm.push('`A` closed book · `E` irrelevant length-matched · `G` raw guideline text · `K` graph-structured.');
  Lm.push('The mock provider is a plumbing test and returns a hash-based letter; its accuracy is not a result.');
  fs.writeFileSync(path.join(dir, 'score_report.md'), Lm.join('\n') + '\n', 'utf8');

  return { report, file: path.join(dir, 'score_report.json'), md: path.join(dir, 'score_report.md') };
}

function pct(x) {
  return x === null || x === undefined ? '—' : fmtPct(x, 1);
}
function fmtSigned(x) {
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}`;
}

export function printScore(report) {
  for (const m of report.models) {
    L.info(`\n${m.model.label} (n=${m.n_items})`);
    for (const a of ['A', 'E', 'G', 'K']) {
      const x = m.accuracy[a];
      L.info(`  ${a}  ${x.correct}/${x.n}  ${pct(x.accuracy)}  [${fmtPct(x.wilson95[0], 1)}, ${fmtPct(x.wilson95[1], 1)}]`);
    }
    const p = m.pairs['K-A'];
    if (p) L.info(`  K−A: ${fmtSigned(p.diff_pp)} pp (discordant ${p.discordant_xy}:${p.discordant_yx}, exact p=${p.p_exact})`);
  }
}
