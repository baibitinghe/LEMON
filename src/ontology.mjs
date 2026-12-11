// Ontology, relation contracts and gazetteer.
//
// The ontology declares entity types and relation families. A relation
// contract is the unit that binds an agent: it fixes the permitted head/tail
// types, the direction, the judgement labels, the fields the agent must
// return, and the prompt template. Extraction is therefore not "find triples
// in this passage" but "decide, for this one relation, whether it holds".
//
// The default bundle is the LCI-KG ontology (18 entity types, 23 relations,
// 7 families, 43 contracts, 3,410 gazetteer entries). Any compatible bundle
// can be substituted through config.ontology.

import fs from 'node:fs';
import path from 'node:path';
import { readJson, readJsonl, words, normalizeTerm } from './util.mjs';

export class OntologyError extends Error {}

export function loadOntology(cfg) {
  const file = cfg.ontology.file;
  if (!fs.existsSync(file)) throw new OntologyError(`ontology not found: ${file}`);
  const ontology = readJson(file);

  const dir = cfg.ontology.contractsDir;
  if (!fs.existsSync(dir)) throw new OntologyError(`contracts directory not found: ${dir}`);
  const contracts = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const c = readJson(path.join(dir, f));
      c._file = f;
      return c;
    });

  const gazFile = cfg.ontology.gazetteer;
  const gazetteer = fs.existsSync(gazFile) ? readJsonl(gazFile) : [];

  return { ontology, contracts, gazetteer };
}

export function validateBundle({ ontology, contracts, gazetteer }) {
  const errors = [];
  const entityTypes = new Set((ontology.entity_types || []).map((e) => e.id));
  const relations = new Set((ontology.relations || []).map((r) => (typeof r === 'string' ? r : r.id)));
  const families = new Set((ontology.relation_families || []).map((f) => f.id));

  if (!entityTypes.size) errors.push('ontology has no entity_types');
  if (!relations.size) errors.push('ontology has no relations');
  if (!families.size) errors.push('ontology has no relation_families');
  if (!contracts.length) errors.push('no relation contracts found');

  const ids = new Set();
  for (const c of contracts) {
    const where = c.contract_id || c._file;
    if (!c.contract_id) errors.push(`${where}: missing contract_id`);
    if (ids.has(c.contract_id)) errors.push(`${where}: duplicate contract_id`);
    ids.add(c.contract_id);
    if (!c.relation) errors.push(`${where}: missing relation`);
    else if (!relations.has(c.relation)) errors.push(`${where}: relation ${c.relation} is not declared in the ontology`);
    if (!Array.isArray(c.head_types) || !c.head_types.length) errors.push(`${where}: head_types is empty`);
    if (!Array.isArray(c.tail_types) || !c.tail_types.length) errors.push(`${where}: tail_types is empty`);
    for (const t of [...(c.head_types || []), ...(c.tail_types || [])]) {
      if (!entityTypes.has(t)) errors.push(`${where}: unknown entity type ${t}`);
    }
    if (!['forward', 'reverse', 'symmetric'].includes(c.direction)) {
      errors.push(`${where}: direction must be forward / reverse / symmetric`);
    }
    if (!c.prompt_template || !c.prompt_template.includes('{text}')) {
      errors.push(`${where}: prompt_template must contain {text}`);
    }
    if (!c.prompt_template || !c.prompt_template.includes('{head_terms}')) {
      errors.push(`${where}: prompt_template must contain {head_terms}`);
    }
    if (!c.prompt_template || !c.prompt_template.includes('{tail_terms}')) {
      errors.push(`${where}: prompt_template must contain {tail_terms}`);
    }
    if (!Array.isArray(c.required_return) || !c.required_return.includes('evidence_span')) {
      errors.push(`${where}: required_return must include evidence_span`);
    }
  }

  // Gazetteer
  const gTerms = new Set();
  for (const g of gazetteer) {
    const term = typeof g === 'string' ? g : g.canonical;
    if (!term) { errors.push('gazetteer entry without a canonical term'); continue; }
    const n = normalizeTerm(term);
    if (gTerms.has(n)) errors.push(`duplicate gazetteer term: ${term}`);
    gTerms.add(n);
    if (typeof g === 'object' && g.type && !entityTypes.has(g.type)) {
      errors.push(`gazetteer term ${term}: unknown type ${g.type}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    counts: {
      entity_types: entityTypes.size,
      relations: relations.size,
      relation_families: families.size,
      contracts: contracts.length,
      gazetteer_terms: gazetteer.length,
    },
  };
}

/** Index contracts by id, relation, and the entity types they can start from. */
export function indexContracts(contracts) {
  const byId = new Map();
  const byRelation = new Map();
  const byHeadType = new Map();
  for (const c of contracts) {
    byId.set(c.contract_id, c);
    if (!byRelation.has(c.relation)) byRelation.set(c.relation, []);
    byRelation.get(c.relation).push(c);
    for (const t of c.head_types) {
      if (!byHeadType.has(t)) byHeadType.set(t, []);
      byHeadType.get(t).push(c);
    }
  }
  return { byId, byRelation, byHeadType };
}

/** Gazetteer index with document-frequency-aware term matching. */
export class Gazetteer {
  constructor(rows, { nPapers = 0, maxDfFrac = 0.12 } = {}) {
    this.nPapers = nPapers || Math.max(1, rows.length);
    this.maxDfFrac = maxDfFrac;
    this.byTerm = new Map();      // normalised surface -> { canonical, type, df }
    this.firstTokens = new Set();
    this.maxLen = 1;
    this.eligible = new Set();

    for (const row of rows) {
      const canonical = typeof row === 'string' ? row : row.canonical;
      if (!canonical) continue;
      const type = typeof row === 'string' ? 'Entity' : row.type;
      const df = Number((typeof row === 'object' && row.df) || 1);
      const surfaces = [canonical, ...((typeof row === 'object' && row.aliases) || [])];
      for (const surface of surfaces) {
        const n = normalizeTerm(surface);
        if (!n) continue;
        const prev = this.byTerm.get(n);
        if (!prev || df < prev.df) this.byTerm.set(n, { canonical, type, df });
      }
    }

    for (const [term, rec] of this.byTerm) {
      this.maxLen = Math.max(this.maxLen, term.split(' ').length);
      this.firstTokens.add(term.split(' ')[0]);
      if (rec.df / this.nPapers <= this.maxDfFrac) this.eligible.add(term);
    }
  }

  get size() { return this.byTerm.size; }

  /**
   * Match gazetteer terms in a token stream.
   * Returns Map(type -> Set(canonical)).
   */
  match(tokens) {
    const hits = new Map();
    for (let i = 0; i < tokens.length; i++) {
      if (!this.firstTokens.has(tokens[i])) continue;
      for (let n = Math.min(this.maxLen, tokens.length - i); n >= 1; n--) {
        const gram = tokens.slice(i, i + n).join(' ');
        const rec = this.byTerm.get(gram);
        if (!rec || !this.eligible.has(gram)) continue;
        if (!hits.has(rec.type)) hits.set(rec.type, new Set());
        hits.get(rec.type).add(rec.canonical);
      }
    }
    return hits;
  }

  matchText(text) {
    return this.match(words(text));
  }

  typeOf(surface) {
    const rec = this.byTerm.get(normalizeTerm(surface));
    return rec ? rec.type : null;
  }

  canonicalOf(surface) {
    const rec = this.byTerm.get(normalizeTerm(surface));
    return rec ? rec.canonical : null;
  }

  dfOf(surface) {
    const rec = this.byTerm.get(normalizeTerm(surface));
    return rec ? rec.df : 1;
  }
}

/**
 * Which contracts can fire on a chunk, and with which candidate endpoint lists.
 * Mirrors the production router: both a head-type term and a tail-type term
 * must be present; the most specific contracts (rarest tail term) win.
 */
export function routeChunk(hits, contractIndex, gaz, {
  maxTerms = 18,
  maxContracts = 6,
} = {}) {
  const fired = [];
  for (const [type, terms] of hits) {
    const candidates = contractIndex.byHeadType.get(type) || [];
    for (const c of candidates) {
      const headTerms = [...new Set(c.head_types.flatMap((t) => [...(hits.get(t) || [])]))];
      const tailTerms = [...new Set(c.tail_types.flatMap((t) => [...(hits.get(t) || [])]))];
      if (!headTerms.length || !tailTerms.length) continue;
      if (fired.some((f) => f.contract.contract_id === c.contract_id)) continue;
      const spec = Math.min(...tailTerms.map((t) => gaz.dfOf(t)));
      fired.push({
        contract: c,
        headTerms: headTerms.sort((a, b) => a.length - b.length).slice(0, maxTerms),
        tailTerms: tailTerms.sort((a, b) => a.length - b.length).slice(0, maxTerms),
        _spec: spec,
      });
    }
  }
  fired.sort((a, b) => a._spec - b._spec || a.contract.contract_id.localeCompare(b.contract.contract_id));
  return fired.slice(0, maxContracts);
}

export function fillTemplate(contract, chunk, headTerms, tailTerms, maxTextChars = 6000) {
  const h = headTerms.map((x) => `"${x}"`).join(', ') || '(none)';
  const t = tailTerms.map((x) => `"${x}"`).join(', ') || '(none)';
  return contract.prompt_template
    .replaceAll('{section}', chunk.section || 'Body')
    .replaceAll('{text}', String(chunk.text || '').slice(0, maxTextChars))
    .replaceAll('{head_terms}', h)
    .replaceAll('{tail_terms}', t);
}
