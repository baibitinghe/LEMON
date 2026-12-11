// Adapter for an external command.
//
// The framework never edits the wrapped script. It provides ordered execution,
// gates, a ledger and a report; the script keeps its own behaviour. Inputs and
// output locations are injected as environment variables so that the same
// script can be pointed at a different graph directory.

import path from 'node:path';
import { spawn } from 'node:child_process';
import { ensureDir, log as L } from '../util.mjs';

export async function runCommandStage(stage, ctx) {
  const { cfg } = ctx;
  const cwd = path.resolve(cfg.absRoot, stage.cwd || '.');

  const vars = {
    KG_ROOT: cfg.absRoot,
    KG_OUT_DIR: cfg.paths.outDir,
    KG_IN_DIR: cfg.paths.inDir,
    KG_INPUT: ctx.input || cfg.paths.inputFile || '',
    KG_STAGING_DIR: cfg.paths.stagingDir,
    KG_LEDGER: cfg.llm.ledgerAbs,
    KG_MODEL: cfg.llm.model,
    LEMON_ROOT: cfg.absRoot,
    LEMON_OUT_DIR: cfg.paths.outDir,
    LEMON_STAGING_DIR: cfg.paths.stagingDir,
    LEMON_LEDGER: cfg.llm.ledgerAbs,
    ...(stage.env || {}),
  };
  const argv = (Array.isArray(stage.args) ? stage.args : [])
    .map((a) => String(a).replace(/\$\{(\w+)\}/g, (_, k) => vars[k] ?? ''));

  const apiKey = process.env[cfg.llm.apiKeyEnv];
  const baseUrl = process.env[cfg.llm.baseUrlEnv] || cfg.llm.baseUrl;
  if (apiKey) vars.LLM_API_KEY = apiKey;
  if (baseUrl) vars.LLM_BASE_URL = baseUrl;

  if (ctx.dryRun) {
    L.dim(`    [dry-run] ${stage.command} ${argv.join(' ')}   (cwd=${path.relative(cfg.absRoot, cwd) || '.'})`);
    return { skipped: true };
  }

  ensureDir(cfg.paths.stagingDir);
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(stage.command, argv, {
      cwd,
      env: { ...process.env, ...vars },
      stdio: stage.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      shell: process.platform === 'win32',
    });

    let out = '', err = '';
    if (stage.capture) {
      child.stdout.on('data', (d) => { out += d.toString(); });
      child.stderr.on('data', (d) => { err += d.toString(); });
    }

    const timer = stage.timeoutMs
      ? setTimeout(() => { child.kill(); reject(new Error(`stage ${stage.id} timed out`)); }, stage.timeoutMs)
      : null;

    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      if (code !== 0) {
        const tail = (err || out).split('\n').slice(-8).join('\n');
        return reject(new Error(`stage ${stage.id} exited with code ${code}\n${tail}`));
      }
      resolve({ ms, stdout: out, stderr: err });
    });
  });
}
