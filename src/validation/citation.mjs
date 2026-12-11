// Citation-layer audit: extract DOIs from free-text answers and (optionally)
// resolve them against Crossref.
//
// An unresolvable DOI is not proof that a work does not exist. The reported
// quantity is therefore a "Crossref-unresolvable DOI rate", not a fabricated
// citation rate.

import fs from 'node:fs';
import path from 'node:path';
import { writeJson, log as L } from '../util.mjs';

const DOI_RE = /10\.\d{4,9}\/[^\s,;)\]>"']+/g;

export function extractDois(text) {
  return [...String(text || '').matchAll(DOI_RE)].map((m) => m[0].replace(/\.$/, ''));
}

async function resolveDoi(doi, timeoutMs = 15000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      signal: ac.signal,
      headers: { 'User-Agent': 'LEMON-framework/0.1 (citation audit)' },
    });
    if (!res.ok) return { doi, status: res.status, resolved: false };
    const j = await res.json();
    return { doi, status: 200, resolved: true, title: j?.message?.title?.[0] || '' };
  } catch (e) {
    return { doi, status: null, resolved: false, error: e.message };
  } finally {
    clearTimeout(t);
  }
}

export async function runCitationAudit(cfg, { online = false } = {}) {
  const v = cfg.validation || {};
  const dir = v.outDir || cfg.layerDir('V');
  const files = fs.readdirSync(dir).filter((f) => /^results_.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error(`no results_*.json in ${dir}`);

  const cache = new Map();
  const models = [];
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const byArm = {};
    for (const it of j.items) {
      for (const arm of j.arms) {
        const raw = it.raws?.[arm] || '';
        const dois = [...new Set(extractDois(raw))];
        byArm[arm] = byArm[arm] || { items: 0, items_with_doi: 0, dois: new Set(), unresolved: 0 };
        byArm[arm].items++;
        if (dois.length) byArm[arm].items_with_doi++;
        for (const d of dois) byArm[arm].dois.add(d);
      }
    }
    let unresolved = 0, resolved = 0;
    if (online) {
      for (const arm of Object.keys(byArm)) {
        for (const doi of byArm[arm].dois) {
          if (!cache.has(doi)) cache.set(doi, await resolveDoi(doi));
          const r = cache.get(doi);
          if (r.resolved) resolved++; else unresolved++;
        }
      }
    }
    const arms = {};
    for (const [arm, x] of Object.entries(byArm)) {
      arms[arm] = {
        items: x.items,
        items_with_doi: x.items_with_doi,
        dois: x.dois.size,
        ets: +(x.items_with_doi / Math.max(1, x.items)).toFixed(4),
        unresolved_dois: online ? [...x.dois].filter((d) => !cache.get(d)?.resolved).length : null,
        unresolvable_rate: online ? +([...x.dois].filter((d) => !cache.get(d)?.resolved).length / Math.max(1, x.dois.size)).toFixed(4) : null,
      };
    }
    models.push({ model: j.model?.label || f, arms });
  }

  const report = {
    generated_at: new Date().toISOString(),
    online,
    note: online
      ? 'DOIs were resolved against Crossref; unresolved is not proof of fabrication.'
      : 'Offline mode: DOIs were extracted but not resolved. Pass --online to resolve against Crossref.',
    models,
  };
  writeJson(path.join(dir, 'citation_report.json'), report);
  return report;
}
