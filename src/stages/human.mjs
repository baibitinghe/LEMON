// Human-in-the-loop stage.
//
// No real literature pipeline is fully automatic: some full texts can only be
// obtained through an institutional subscription, interlibrary loan, or the
// authors. Most pipelines hide that in a footnote, after which nobody can say
// how many papers were missing, why, or whether they were recovered.
//
// This stage makes the manual step auditable:
//   1. turn the upstream failure ledger into a worklist (a CSV Excel can open)
//   2. read a decision ledger in which every item has a terminal state
//   3. count decided / undecided and honour the onUndecided policy
//   4. write a recovery report that explicitly lists what is still open
//
// Hard rule: every pending paper must reach a terminal state. No silent gaps.

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readJsonl, writeJsonl, writeJson, exists } from '../util.mjs';

export const DEFAULT_STATES = [
  'recovered',
  'no-free-version',
  'ill-requested',
  'author-requested',
  'abandoned',
];

const UNRESOLVED = new Set(['ill-requested', 'author-requested']);

function readLedger(file) {
  if (!exists(file)) return new Map();
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const map = new Map();
  let rows;
  if (file.endsWith('.csv')) {
    const lines = txt.split(/\r?\n/).filter(Boolean);
    if (!lines.length) return map;
    const header = lines[0].split(',').map((s) => s.trim());
    rows = lines.slice(1).map((line) => {
      const cells = [];
      let field = '', inQ = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inQ) {
          if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
          else if (c === '"') inQ = false;
          else field += c;
        } else if (c === '"') inQ = true;
        else if (c === ',') { cells.push(field); field = ''; }
        else field += c;
      }
      cells.push(field);
      return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
    });
  } else {
    rows = readJsonl(file);
  }
  for (const r of rows) {
    const pid = r.pid || r.PID || r.id;
    const state = r.state || r.status || r['终态'];
    if (!pid || !state) continue;
    map.set(String(pid), {
      state: String(state).trim(),
      by: r.by || r['操作人'] || '',
      at: r.at || r['时间'] || '',
      note: r.note || r['备注'] || '',
    });
  }
  return map;
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function runHumanStage(stage, ctx) {
  const { cfg } = ctx;
  const dir = cfg.layerDir(stage.layer);
  ensureDir(dir);

  const states = stage.terminalStates || DEFAULT_STATES;
  const policy = stage.onUndecided || 'block';

  const fromLayer = stage.fromLayer || 'A3';
  const fromFile = path.join(cfg.layerDir(fromLayer), stage.from || 'fetched.jsonl');
  const pendingValue = stage.pendingValue || 'missing';
  const statusField = stage.statusField || 'status';

  let all = [];
  if (exists(fromFile)) all = readJsonl(fromFile);
  else if (!ctx.dryRun) throw new Error(`human stage ${stage.id}: upstream ledger not found: ${fromFile}`);

  const pending = all.filter((r) => String(r[statusField]) === pendingValue);
  const worklistFile = path.join(dir, stage.worklist || 'worklist.csv');
  const ledgerFile = path.join(dir, stage.ledger || 'decision_ledger.jsonl');

  // 1. worklist
  if (!ctx.dryRun && stage.generateWorklist !== false) {
    const header = ['pid', 'doi', 'title', 'year', 'journal', 'reason',
      'route_publisher', 'route_pubmed', 'route_scholar', 'state', 'by', 'at', 'note'];
    const lines = [header.join(',')];
    for (const r of pending) {
      const doi = r.doi || '';
      lines.push([
        r.pid, doi, (r.title || '').slice(0, 160), r.year || '', r.journal || '',
        r.reason || r.why || '',
        doi ? `https://doi.org/${doi}` : '',
        doi ? `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(doi)}` : '',
        r.title ? `https://scholar.google.com/scholar?q=${encodeURIComponent(String(r.title).slice(0, 120))}` : '',
        '', '', '', '',
      ].map(csvCell).join(','));
    }
    fs.writeFileSync(worklistFile, lines.join('\n') + '\n', 'utf8');
    if (stage.instruction) {
      fs.writeFileSync(
        path.join(dir, 'worklist_README.md'),
        `# ${stage.id} - manual recovery\n\n${stage.instruction}\n\n`
        + `- Worklist: \`${path.basename(worklistFile)}\`\n`
        + `- Decision ledger: \`${path.basename(ledgerFile)}\`\n`
        + `- Terminal states: ${states.join(' / ')}\n`
        + `- Pending: ${pending.length}\n`,
        'utf8'
      );
    }
  }

  // 2. decision ledger
  if (!ctx.dryRun && !exists(ledgerFile)) fs.writeFileSync(ledgerFile, '', 'utf8');
  const ledger = readLedger(ledgerFile);
  const rows = pending.map((r) => ({ pid: r.pid, decision: ledger.get(String(r.pid)) || null }));
  const decided = rows.filter((x) => x.decision && states.includes(x.decision.state));
  let undecided = rows.filter((x) => !x.decision || !states.includes(x.decision.state));

  // 3. policy
  const autoDecided = [];
  if (undecided.length && policy === 'auto') {
    const out = exists(ledgerFile)
      ? fs.readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean)
      : [];
    for (const x of undecided) {
      const rec = {
        pid: x.pid,
        state: 'no-free-version',
        by: 'auto(demo)',
        at: new Date().toISOString(),
        note: 'offline demo auto-terminal; production must be manual',
      };
      out.push(JSON.stringify(rec));
      autoDecided.push(rec);
    }
    if (!ctx.dryRun) fs.writeFileSync(ledgerFile, out.join('\n') + '\n', 'utf8');
    undecided = [];
  }

  const byState = {};
  for (const x of decided) byState[x.decision.state] = (byState[x.decision.state] || 0) + 1;

  const report = {
    generated_at: new Date().toISOString(),
    stage: stage.id,
    from: path.relative(cfg.paths.outDir, fromFile),
    pending: pending.length,
    decided: decided.length,
    undecided: undecided.length,
    by_state: byState,
    recovered: byState.recovered || 0,
    unresolved: decided.filter((x) => UNRESOLVED.has(x.decision.state)).length,
    abandoned_without_note: decided.filter((x) => x.decision.state === 'abandoned' && !x.decision.note).length,
    auto_decided: autoDecided.length,
    policy,
    undecided_pids: undecided.slice(0, 50).map((x) => x.pid),
  };

  if (!ctx.dryRun) {
    writeJson(path.join(dir, stage.report || 'recovery_report.json'), report);
    writeJsonl(path.join(dir, 'decisions_resolved.jsonl'),
      decided.map((x) => ({ pid: x.pid, ...x.decision })));
  }

  if (undecided.length && policy === 'block') {
    throw new Error(
      `manual recovery has ${undecided.length} undecided item(s) out of ${pending.length}.\n`
      + `  Fill the ledger: ${path.relative(cfg.absRoot, ledgerFile)}\n`
      + `  Terminal states: ${states.join(' / ')}\n`
      + `  First open ids: ${undecided.slice(0, 5).map((x) => x.pid).join(', ')}`
    );
  }

  return {
    metrics: {
      pending: pending.length, decided: decided.length, undecided: undecided.length,
      recovered: report.recovered, unresolved: report.unresolved, auto_decided: autoDecided.length,
    },
    note: pending.length
      ? `pending ${pending.length}: decided ${decided.length} (recovered ${report.recovered})`
        + (autoDecided.length ? `, demo auto-terminal ${autoDecided.length}` : '')
      : 'no upstream failures; nothing to recover',
  };
}
