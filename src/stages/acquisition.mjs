// Literature Acquisition Layer (A1-A5).
//
// A1  ingest a bibliographic table into stable internal records
// A2  apply rule-based screening, with every exclusion booked by reason
// A3  decide full-text availability; route failures to manual recovery
// A4  human recovery (see human.mjs)
// A5  finalise the corpus and cut section-aware, overlapping chunks

import fs from 'node:fs';
import path from 'node:path';
import {
  ensureDir, readJson, writeJson, readJsonl, writeJsonl,
  normalizeTerm, normalizeTitle, sha256Text, shortId, sentenceSpans,
  countLines,
} from '../util.mjs';
import { readExport, keyOf, fingerprint, loadExistingKeys, diffNew } from '../incremental.mjs';

const dirOf = (cfg, layer) => cfg.layerDir(layer);

function pick(row, names) {
  for (const n of names) {
    if (row[n] !== undefined && row[n] !== null && row[n] !== '') return row[n];
  }
  return '';
}

function titleOf(row) {
  return String(pick(row, ['title', 'Title', 'Article Title', '标题'])).trim();
}

function textOf(row) {
  return String(pick(row, ['fulltext', 'Full Text', 'text', 'Text'])).trim();
}

function abstractOf(row) {
  return String(pick(row, ['abstract', 'Abstract', '摘要'])).trim();
}

/* ------------------------------------------------------------------ A1 */

export async function a1_ingest(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'A1');
  ensureDir(dir);

  const inputFile = ctx.input || cfg.paths.inputFile;
  if (!inputFile) throw new Error('no bibliography: pass --input or set paths.inputFile');
  const rows = readExport(inputFile);

  const recordsFile = path.join(dir, 'records.jsonl');
  const existing = readJsonl(recordsFile);
  const existingKeys = new Set(existing.flatMap((r) => r.keys || keyOf(cfg, r)));
  const seen = new Set(existingKeys);
  const records = existing.slice();
  const duplicate = [];
  let noIdentifier = 0;
  let newRecords = 0;

  for (const r of rows) {
    const ks = keyOf(cfg, r);
    const title = titleOf(r);
    if (!ks.length) {
      noIdentifier++;
      continue;
    }
    const hit = ks.find((k) => seen.has(k));
    if (hit) {
      duplicate.push({ title, key: hit.split(':')[0], already_present: existingKeys.has(hit) });
      continue;
    }
    ks.forEach((k) => seen.add(k));

    const doi = String(pick(r, ['doi', 'DOI', 'DOI Identifier'])).trim();
    const eid = String(pick(r, ['eid', 'EID'])).trim();
    const pid = 'P' + shortId(ks[0] || title, 7);
    newRecords++;

    records.push({
      pid,
      doi,
      eid,
      title,
      title_norm: normalizeTitle(title),
      year: String(pick(r, ['year', 'Year', 'Publication Year'])).trim(),
      journal: String(pick(r, ['journal', 'Journal', 'Source title', 'Source Title'])).trim(),
      authors: String(pick(r, ['authors', 'Authors', 'Author full names'])).trim(),
      abstract: abstractOf(r),
      doc_type: String(pick(r, ['doc_type', 'Document Type', 'document_type'])).trim(),
      language: String(pick(r, ['language', 'Language'])).trim(),
      keywords: String(pick(r, ['keywords', 'Keywords', 'Author Keywords', 'Index Keywords'])).trim(),
      fulltext: textOf(r),
      oa: String(pick(r, ['oa', 'oa_url', 'pdf', 'PDF Link', 'open_access_url'])).trim(),
      keys: ks,
    });
  }

  const alreadyPresent = duplicate.filter((d) => d.already_present).length;
  writeJsonl(path.join(dir, 'records.jsonl'), records);
  writeJson(path.join(dir, 'ingest_report.json'), {
    generated_at: new Date().toISOString(),
    input: path.basename(inputFile),
    input_sha256: fingerprint(inputFile).sha256,
    rows: rows.length,
    loaded: records.length,
    new_records: newRecords,
    already_present: alreadyPresent,
    duplicate_within_batch: duplicate.length - alreadyPresent,
    no_identifier: noIdentifier,
    dedupe_keys: cfg.dedupeKeys || ['doi', 'eid', 'title_norm'],
  });

  return {
    metrics: {
      rows: rows.length, loaded: records.length, new_records: newRecords,
      duplicate: duplicate.length, no_identifier: noIdentifier,
    },
    note: `${rows.length} rows -> ${records.length} records (+${newRecords} new, ${alreadyPresent} already present, ${duplicate.length - alreadyPresent} batch duplicates, no id ${noIdentifier})`,
  };
}

/* ------------------------------------------------------------------ A2 */

const DEFAULT_RULES = {
  minYear: 2015,
  languages: ['english', 'eng', 'en'],
  documentTypes: ['article', 'review', 'journal article'],
  cancerTerms: ['lung cancer', 'lung carcinoma', 'nsclc', 'sclc', 'pulmonary nodule', 'lung nodule',
    'lung adenocarcinoma', 'lung neoplasm', 'pulmonary carcinoma', 'non-small cell', 'small cell lung'],
  imagingTerms: ['ct', 'computed tomography', 'pet', 'positron emission', 'mri', 'magnetic resonance',
    'radiograph', 'x-ray', 'ultrasound', 'imaging', 'radiomic', 'radiomics', 'scintigraphy',
    'nuclear medicine', 'multimodal'],
};

export async function a2_screen(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'A2');
  ensureDir(dir);
  const records = readJsonl(path.join(dirOf(cfg, 'A1'), 'records.jsonl'));
  const rules = { ...DEFAULT_RULES, ...(stage.rules || {}) };

  const kept = [];
  const rejected = [];
  const reject = (r, reason) => rejected.push({
    pid: r.pid, doi: r.doi, title: r.title, year: r.year,
    reason, screening: reason,
  });

  for (const r of records) {
    const year = Number(r.year);
    const lang = String(r.language || '').toLowerCase().trim();
    const dtype = String(r.doc_type || '').toLowerCase().trim();
    const hay = normalizeTerm(`${r.title} ${r.keywords} ${r.abstract}`);

    if (lang && !rules.languages.some((x) => lang === x || lang.startsWith(x))) {
      reject(r, 'not-english'); continue;
    }
    if (Number.isFinite(year) && year < rules.minYear) {
      reject(r, 'before-min-year'); continue;
    }
    if (dtype && rules.documentTypes.length
      && !rules.documentTypes.some((x) => dtype.includes(x))) {
      reject(r, 'not-article-or-review'); continue;
    }
    if (/retract/i.test(`${r.title} ${r.abstract}`)) {
      reject(r, 'retracted'); continue;
    }
    const hasCancer = rules.cancerTerms.some((t) => hay.includes(normalizeTerm(t)));
    const hasImaging = rules.imagingTerms.some((t) => hay.includes(normalizeTerm(t)));
    if (!hasCancer || !hasImaging) {
      reject(r, 'no-lung-cancer-imaging-term'); continue;
    }
    kept.push(r);
  }

  writeJsonl(path.join(dir, 'screened.jsonl'), kept);
  writeJsonl(path.join(dir, 'screening_rejected.jsonl'), rejected);
  const byReason = {};
  for (const r of rejected) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  writeJson(path.join(dir, 'screening_report.json'), {
    generated_at: new Date().toISOString(),
    rules,
    entered: records.length,
    kept: kept.length,
    rejected: rejected.length,
    account_gap: records.length - kept.length - rejected.length,
    by_reason: byReason,
    pass_rate: records.length ? +(kept.length / records.length).toFixed(4) : 0,
  });

  return {
    metrics: {
      entered: records.length, kept: kept.length, rejected: rejected.length,
      account_gap: records.length - kept.length - rejected.length,
    },
    note: `${records.length} -> ${kept.length} (rejected ${rejected.length}: ${Object.entries(byReason).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'})`,
  };
}

/* ------------------------------------------------------------------ A3 */

async function unpaywallLookup(doi, email, timeoutMs = 15000) {
  if (!doi || !email) return null;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(email)}`, { signal: ac.signal });
    if (!res.ok) return null;
    const j = await res.json();
    const loc = j?.best_oa_location;
    return loc?.url_for_pdf || loc?.url || null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function a3_fetch(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'A3');
  ensureDir(dir);
  const records = readJsonl(path.join(dirOf(cfg, 'A2'), 'screened.jsonl'));
  const outFile = path.join(dir, 'fetched.jsonl');
  const existing = new Map(readJsonl(outFile).map((r) => [String(r.pid), r]));

  const email = process.env.UNPAYWALL_EMAIL || '';
  const resolveOA = stage.resolveOpenAccess === true && !!email;

  const out = [];
  for (const r of records) {
    if (existing.has(String(r.pid))) { out.push(existing.get(String(r.pid))); continue; }
    let oa = String(r.oa || '').trim();
    let via = '', reason = '';

    if (!oa && resolveOA) {
      const found = await unpaywallLookup(r.doi, email);
      if (found) { oa = found; via = 'unpaywall'; }
    }

    let status;
    if (oa && /^https?:/i.test(oa)) { status = 'fetched'; via = via || 'open-access'; }
    else if (oa && fs.existsSync(oa)) { status = 'fetched'; via = 'local-pdf'; }
    else if (String(r.fulltext || '').length > 400) { status = 'fetched'; via = 'list-provided-fulltext'; }
    else {
      status = 'missing';
      reason = r.abstract ? 'no-open-access-version' : 'no-retrievable-text';
    }

    out.push({
      pid: r.pid,
      doi: r.doi,
      title: r.title,
      year: r.year,
      journal: r.journal,
      status,
      via,
      reason,
      oa_url: /^https?:/i.test(oa) ? oa : '',
      route_publisher: r.doi ? `https://doi.org/${r.doi}` : '',
      route_pubmed: r.doi ? `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(r.doi)}` : '',
    });
  }

  writeJsonl(outFile, out);
  const fetched = out.filter((r) => r.status === 'fetched').length;
  const missing = out.length - fetched;
  const byReason = {};
  for (const r of out) if (r.reason) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  const byVia = {};
  for (const r of out) if (r.via) byVia[r.via] = (byVia[r.via] || 0) + 1;

  writeJson(path.join(dir, 'fetch_report.json'), {
    generated_at: new Date().toISOString(),
    total: out.length,
    fetched,
    missing,
    fetch_rate: out.length ? +(fetched / out.length).toFixed(4) : 0,
    by_via: byVia,
    by_reason: byReason,
    unpaywall_enabled: resolveOA,
  });

  return {
    metrics: { total: out.length, fetched, missing, fetch_rate: out.length ? +(fetched / out.length).toFixed(4) : 0 },
    note: `full text available for ${fetched}/${out.length}; ${missing} routed to manual recovery`,
  };
}

/* ------------------------------------------------------------------ A5 */

const HEADING = /^(#{1,3})\s+(.+?)\s*$/;
const KNOWN_HEADING = /^(abstract|introduction|background|methods|materials and methods|results|discussion|conclusions?|references|supplementary)\s*$/i;

export function splitSections(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let cur = { name: 'Body', lines: [] };

  const flush = () => {
    const body = cur.lines.join('\n').trim();
    if (body) out.push({ name: cur.name, text: body });
    cur = { name: 'Body', lines: [] };
  };

  for (const line of lines) {
    const h = HEADING.exec(line.trim());
    if (h) { flush(); cur.name = h[2].trim(); continue; }
    const plain = line.trim().replace(/[:.]$/, '');
    if (plain.length <= 40 && KNOWN_HEADING.test(plain)) { flush(); cur.name = plain; continue; }
    cur.lines.push(line);
  }
  flush();
  return out.length ? out : [{ name: 'Body', text: String(text || '').trim() }];
}

function chunkSection(section, { targetWords, minWords, overlap }) {
  const spans = sentenceSpans(section.text);
  if (!spans.length) return [];
  const chunks = [];
  let i = 0;
  while (i < spans.length) {
    let w = 0;
    let j = i;
    while (j < spans.length && (w < targetWords || j === i)) {
      w += spans[j].text.split(/\s+/).filter(Boolean).length;
      j++;
    }
    const text = spans.slice(i, j).map((s) => s.text).join(' ');
    const nWords = text.split(/\s+/).filter(Boolean).length;
    chunks.push({ text, n_words: nWords });
    if (j >= spans.length) break;
    i = Math.max(i + 1, j - overlap);
  }
  return chunks.filter((c) => c.n_words >= minWords);
}

export async function a5_corpus(stage, ctx) {
  const { cfg } = ctx;
  const dir = dirOf(cfg, 'A5');
  ensureDir(dir);

  const records = readJsonl(path.join(dirOf(cfg, 'A2'), 'screened.jsonl'));
  const fetched = new Map(readJsonl(path.join(dirOf(cfg, 'A3'), 'fetched.jsonl')).map((r) => [String(r.pid), r]));
  const decisions = new Map(readJsonl(path.join(dirOf(cfg, 'A4'), 'decisions_resolved.jsonl')).map((r) => [String(r.pid), r]));

  const papers = [];
  const rejected = [];
  const retrievedAt = new Date().toISOString();

  for (const r of records) {
    const f = fetched.get(String(r.pid)) || {};
    const d = decisions.get(String(r.pid)) || {};
    const recovered = d.state === 'recovered';
    const fulltext = String(r.fulltext || '');
    const hasFull = f.status === 'fetched' || recovered;
    const text = fulltext || String(r.abstract || '');
    if (!text) { rejected.push({ pid: r.pid, reason: 'no-text' }); continue; }

    const scope = (hasFull && (fulltext.length > 400 || recovered)) ? 'fulltext' : 'abstract';
    papers.push({
      pid: r.pid,
      doi: r.doi,
      eid: r.eid,
      title: r.title,
      title_norm: r.title_norm,
      year: r.year,
      journal: r.journal,
      authors: r.authors,
      abstract: r.abstract,
      doc_type: r.doc_type,
      language: r.language,
      keywords: r.keywords,
      scope,
      text,
      n_chars: text.length,
      fetch: { status: f.status || 'unknown', via: f.via || '', reason: f.reason || '' },
      recovery: d.state || null,
      retrieved_at: retrievedAt,
    });
  }

  writeJsonl(path.join(dir, 'papers.jsonl'), papers);
  writeJsonl(path.join(dir, 'corpus_rejected.jsonl'), rejected);

  const targetWords = Number(stage.targetWords || 800);
  const minWords = Number(stage.minWords || 60);
  const overlap = Number(stage.overlapSentences ?? 1);
  const chunks = [];
  let discarded = 0;

  for (const p of papers) {
    const sections = splitSections(p.text);
    sections.forEach((sec) => {
      const slug = sec.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Body';
      const pieces = chunkSection(sec, { targetWords, minWords, overlap });
      const all = chunkSection(sec, { targetWords, minWords: 0, overlap });
      discarded += all.length - pieces.length;
      pieces.forEach((c, i) => {
        chunks.push({
          chunk_id: `${p.pid}::${p.scope}::${slug}::${i}`,
          pid: p.pid,
          module: null,
          scope: p.scope,
          section: sec.name,
          index: i,
          n_words: c.n_words,
          n_chars: c.text.length,
          text: c.text,
        });
      });
    });
  }

  writeJsonl(path.join(dir, 'chunks.jsonl'), chunks);
  const nFull = papers.filter((p) => p.scope === 'fulltext').length;
  const totalChars = papers.reduce((a, p) => a + p.n_chars, 0);
  writeJson(path.join(dir, 'corpus_report.json'), {
    generated_at: retrievedAt,
    papers: papers.length,
    fulltext: nFull,
    abstract_only: papers.length - nFull,
    fulltext_rate: papers.length ? +(nFull / papers.length).toFixed(4) : 0,
    chars: totalChars,
    chunks: chunks.length,
    chunks_discarded_short: discarded,
    chunking: { target_words: targetWords, min_words: minWords, overlap_sentences: overlap },
    rejected: rejected.length,
  });

  return {
    metrics: {
      papers: papers.length, fulltext: nFull, abstract_only: papers.length - nFull,
      chunks: chunks.length, chars: totalChars, rejected: rejected.length,
    },
    note: `${papers.length} papers (${nFull} full text) -> ${chunks.length} chunks; ${totalChars.toLocaleString()} chars`,
  };
}
