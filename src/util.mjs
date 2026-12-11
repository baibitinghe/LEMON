// Small, dependency-free helpers shared by the whole framework.
//
// Everything here is deterministic: no randomness, no wall-clock value that
// ends up in a graph artefact, no network. That is what lets a rerun of a
// deterministic stage produce byte-identical output.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/* ------------------------------------------------------------------ CLI */

/**
 * Parse --key=value, --key value and --flag arguments.
 * Returns { _: [positional], ...pairs }.
 */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) { out[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out[key] = next; i++; }
    else out[key] = true;
  }
  return out;
}

export const flag = (v) => v === true || v === 'true' || v === '1' || v === 'yes';

/* ------------------------------------------------------------------ paths */

export function resolveFrom(root, p) {
  if (!p) return p;
  return path.isAbsolute(p) ? p : path.join(root, p);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

export function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function writeJson(p, obj) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  return p;
}

/* ------------------------------------------------------------------ JSONL */

export function readJsonl(p) {
  if (!exists(p)) return [];
  const txt = fs.readFileSync(p, 'utf8');
  const rows = [];
  for (const line of txt.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { rows.push(JSON.parse(s)); } catch { /* a corrupt line is reported by a gate, not hidden */ }
  }
  return rows;
}

export function writeJsonl(p, rows) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
  return p;
}

export function appendJsonl(p, row) {
  ensureDir(path.dirname(p));
  fs.appendFileSync(p, JSON.stringify(row) + '\n', 'utf8');
}

export function countLines(p) {
  if (!exists(p)) return 0;
  let n = 0;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) if (line.trim()) n++;
  return n;
}

/* ------------------------------------------------------------------ hashing */

export function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function sha256Text(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

/** Short stable id from any string. */
export function shortId(s, n = 7) {
  return sha256Text(s).slice(0, n).toUpperCase();
}

/* ------------------------------------------------------------------ text */

/** Lowercase, replace punctuation with spaces, collapse whitespace. */
export function normalizeTerm(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[^0-9a-z+/\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Title normalisation for deduplication (letters and digits only). */
export function normalizeTitle(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function words(text) {
  const n = normalizeTerm(text);
  return n ? n.split(' ') : [];
}

/** Alphabetic tokens of at least three characters, for topic/keyword work. */
export function tokenize(text) {
  return normalizeTerm(text).match(/[a-z][a-z-]{2,}/g) || [];
}

export function sentences(text) {
  return sentenceSpans(text).map((s) => s.text);
}

/**
 * Split text into sentences while keeping each span's exact character offsets.
 * The offset matters: evidence spans must be copied from the source, not
 * reconstructed from a whitespace-normalised copy.
 */
export function sentenceSpans(text) {
  const out = [];
  const re = /[^.!?。！？\n]+[.!?。！？]*/g;
  const src = String(text || '');
  let m;
  while ((m = re.exec(src))) {
    const raw = m[0];
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (body) out.push({ text: body, start: m.index + lead, end: m.index + lead + body.length });
  }
  return out;
}

export function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Minimal RFC-4180 reader: quoted fields, embedded newlines, escaped quotes. */
export function parseCsv(text) {
  const txt = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let field = '', row = [], inQ = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (inQ) {
      if (c === '"') {
        if (txt[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows.shift().map((h) => h.trim());
  return rows
    .filter((r) => r.some((c) => c !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

/* ------------------------------------------------------------------ numbers */

export function pct(n, d) {
  return d ? n / d : 0;
}

export function fmtPct(x, digits = 2) {
  return `${(Number(x || 0) * 100).toFixed(digits)}%`;
}

export function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

export function sum(xs) {
  return xs.reduce((a, b) => a + b, 0);
}

/* ------------------------------------------------------------------ logging */

const T0 = Date.now();
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const C = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);

export const color = {
  dim: C('2'), bold: C('1'), red: C('31'), green: C('32'),
  yellow: C('33'), blue: C('34'), cyan: C('36'),
};

export const log = {
  info: (m) => console.log(m),
  step: (m) => console.log(`${color.cyan('▸')} ${m}`),
  ok: (m) => console.log(`${color.green('✓')} ${m}`),
  warn: (m) => console.log(`${color.yellow('!')} ${m}`),
  err: (m) => console.error(`${color.red('✗')} ${m}`),
  dim: (m) => console.log(color.dim(m)),
  elapsed: () => ((Date.now() - T0) / 1000).toFixed(1),
};

/* ------------------------------------------------------------------ concurrency */

/** Simple ordered concurrency pool. */
export async function pool(items, worker, concurrency = 4) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Deterministic non-cryptographic hash used to choose among tied candidates. */
export function hash32(s) {
  let h = 2166136261;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
