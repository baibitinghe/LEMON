# Pipeline

The canonical order is fixed by the layer code, not by the order of entries in
`pipeline`. Multiple stages may share a layer; they run in config order.

```
A1 ingest → A2 screen → A3 fetch → A4 human recovery → A5 corpus
B1 bibliometrics → B2 topics → B3 modules → B4 ontology
L1 routing → L2 extraction → L3 validation → L4 materialisation
V validation (separate command)
```

---

## A1 — ingest

**In** `paths.inputFile` (`.csv`, `.jsonl`, `.json`)  
**Out** `records.jsonl`, `ingest_report.json`  
**Kind** builtin `a1_ingest`

Normalises a bibliography export into one internal record per paper. A stable
`pid` is derived from the first available dedupe key. Duplicate keys inside the
same batch are removed and counted. Rows without any key are counted as
`no_identifier` and excluded.

Recognised columns (case-insensitive aliases are handled):

`title` / `Title` / `Article Title`, `doi` / `DOI` / `DOI Identifier`, `eid` /
`EID`, `year` / `Year`, `journal` / `Source title`, `authors` / `Authors`,
`abstract`, `fulltext`, `doc_type` / `Document Type`, `language`, `keywords`,
`oa` / `pdf` / `open_access_url`.

The input SHA-256 is recorded in `ingest_report.json` and carried into the run
provenance.

---

## A2 — screen

**In** `A1/records.jsonl`  
**Out** `screened.jsonl`, `screening_rejected.jsonl`, `screening_report.json`  
**Kind** builtin `a2_screen`

Rule-based exclusions, each booked by reason:

| Reason | Rule |
|---|---|
| `not-english` | `language` is present and outside the configured list |
| `before-min-year` | `year < rules.minYear` |
| `not-article-or-review` | `doc_type` outside the allowed list |
| `retracted` | title or abstract contains "retract" |
| `no-lung-cancer-imaging-term` | title/abstract/keywords contain no configured cancer term or no imaging term |

`account_gap` must be zero: every input row is either kept or rejected.

Production note: the reference rule set is intentionally small. A screening
classifier or an LLM-assisted screen can replace this stage; it must keep the
same three output files and the `account_gap` invariant.

---

## A3 — fetch

**In** `A2/screened.jsonl`  
**Out** `fetched.jsonl`, `fetch_report.json`  
**Kind** builtin `a3_fetch`

Determines full-text availability:

1. an `oa` URL or a local PDF path;
2. a list-provided full text longer than 400 characters;
3. otherwise `missing`, with a reason (`no-open-access-version` or
   `no-retrievable-text`).

If `resolveOpenAccess` is true and `UNPAYWALL_EMAIL` is set, the stage queries
Unpaywall for a DOI. Network failures are non-fatal: the record falls through to
`missing`.

Every missing record carries routing hints (`route_publisher`,
`route_pubmed`) that A4 puts into the worklist.

---

## A4 — manual recovery

**In** `A3/fetched.jsonl`  
**Out** `worklist.csv`, `decision_ledger.jsonl`, `recovery_report.json`  
**Kind** human

A first-class pipeline step, not a footnote. It:

1. writes a worklist with one row per missing paper and blank
   `state/by/at/note` columns;
2. reads a decision ledger (CSV or JSONL);
3. counts decided vs undecided;
4. blocks when `onUndecided = block` and anything is open.

Legal terminal states: `recovered`, `no-free-version`, `ill-requested`,
`author-requested`, `abandoned`. `abandoned` requires a note. There is no
implicit "assume done".

For CI and the offline demo, `onUndecided = auto` plus `_allowAuto: true`
closes open items as `no-free-version` with a visible note. Production configs
must use `block`.

---

## A5 — corpus and chunking

**In** `A2/screened.jsonl`, `A3/fetched.jsonl`, `A4/decisions_resolved.jsonl`  
**Out** `papers.jsonl`, `chunks.jsonl`, `corpus_report.json`  
**Kind** builtin `a5_corpus`

Scope is `fulltext` when a full text was actually retrieved (or a recovery
decision says `recovered`), otherwise `abstract`. Both channels are retained;
an abstract-only paper is evidence at abstract level, not a missing paper.

Chunking follows the paper's description:

- split into sections by Markdown headings or known section names;
- pack sentences to about `targetWords` (default 800), with `overlapSentences`
  (default 1) of overlap;
- discard sections/chunks below `minWords` (default 60; the demo lowers it to
  25 because its synthetic sections are short);
- identify each chunk by `paper :: scope :: section :: index`.

A chunk's text is a reconstruction from sentences, so the verbatim guarantee is
**relative to the chunk**, which is the unit the extraction model sees and the
unit the validator checks. The chunk record carries the exact `chunk_id` used by
every evidence record.

---

## B1 — bibliometrics

**In** `A5/papers.jsonl`  
**Out** `bibliometrics.json`  
**Kind** builtin `b1_bibliometrics`

Reference implementation: year counts, CAGR, log-linear slope and R², journal
counts, Bradford core, author count and Lotka exponent, keyword counts, full-text
rate.

The production implementation (country collaboration, co-occurrence network,
Callon strategic map) is a `command` adapter. Keep the JSON keys that downstream
stages read (`n_papers` is the only one B4 does not need).

---

## B2 — topics

**In** `A5/papers.jsonl`  
**Out** `topics.json`  
**Kind** builtin `b2_topics`

Reference implementation: each paper is assigned the term with the highest
`tf × ln(N/df)` among terms that are neither stopwords nor present in more than
60% of papers. Papers sharing a seed form a topic. The output schema is
`{id, seed, size, terms[], pids[]}`.

Production: embeddings → UMAP → HDBSCAN* → c-TF-IDF, with a pre-registered
hyperparameter grid. A `command` stage can write the same schema.

---

## B3 — modules

**In** `B2/topics.json`, `A5/papers.jsonl`  
**Out** `modules.json`, `paper_modules.json`, `guideline_papers.jsonl`  
**Kind** builtin `b3_modules`

Reference implementation: sort topics by size, cut into `nModules` contiguous
groups, give each module the configured label. Every topic is assigned; no
manual cherry-picking.

`guideline_papers.jsonl` is the M5 candidate set: papers whose title or
`doc_type` contains guideline, consensus, recommendation, position statement, or
management review. M5 is a subset of the same corpus, not a fifth disjoint
topic.

---

## B4 — ontology and contract compilation

**In** `assets/ontology/`, `A5/chunks.jsonl`, `B3/paper_modules.json`  
**Out** `ontology.snapshot.json`, `contracts/`, `gazetteer.jsonl`,
`guideline_chunks.jsonl`, `bundle_report.json`  
**Kind** builtin `b4_ontology`

Validates the bundle before any model is called:

- every entity type, relation and family declared in the ontology exists;
- every contract references declared types and a declared relation;
- every relation has at least one contract;
- every prompt template contains `{text}`, `{head_terms}`, `{tail_terms}`;
- every `required_return` includes `evidence_span`;
- the gazetteer has no duplicate terms and no unknown types.

It then assigns each chunk its paper's module and writes an overlapping M5 copy
of the guideline chunks. The bundle snapshot is copied into the output so that
the graph can be interpreted later without the repository.

---

## L1 — routing

**In** `A5/chunks.jsonl`, `B4/guideline_chunks.jsonl`, bundle  
**Out** `routing_report.json`  
**Kind** builtin `l1_plan`

Deterministic planning only. For every chunk it matches gazetteer terms, finds
the contracts whose head and tail types are both present, ranks them by tail-term
rarity, and caps them per chunk. It reports:

- chunks, chunks routed, route rate;
- relation calls, guideline calls, total calls;
- calls per routed chunk;
- top contracts;
- estimated tokens and cost (if prices are configured).

The plan is recomputed by L2 rather than persisted, so a resumed run uses the
same routing logic.

---

## L2 — extraction

**In** routing + bundle + prompts  
**Out** `triples_raw.jsonl`, `recommendations_raw.jsonl`,
`extraction_report.json`  
**Kind** builtin `l2_extract` (the only corpus-scale model caller)

One call = one chunk × one contract. The prompt is the contract's
`prompt_template` with the chunk text and the candidate endpoint lists filled
in. The response is parsed as JSON; a parse failure is recorded with
`json_parse_failed` and a raw excerpt, not silently dropped.

The guideline part uses a separate prompt
(`assets/prompts/guideline_recommendation.md`) and returns recommendation
records with disease, treatment, line, stage, histology, marker, strength,
direction and span.

Resumability: completed `call_id`s are read from the output files and skipped.
A partial run can be resumed without re-paying.

`extraction.maxCalls` is a safety cap for smoke tests and cost probes; leave it
at 0 for a full run.

---

## L3 — validation

**In** `L2/triples_raw.jsonl`, `L2/recommendations_raw.jsonl`,
`A5/chunks.jsonl`, bundle  
**Out** `triples_validated.jsonl`, `triples_rejected.jsonl`,
`recommendations_validated.jsonl`, `recommendations_rejected.jsonl`,
`validation_report.json`  
**Kind** builtin `l3_validate`

Cascade for literature assertions:

| Reason | Check |
|---|---|
| `endpoint_missing` | head or tail empty |
| `type_pair_illegal` | endpoint not in gazetteer, or type not among the contract's declared types |
| `head_tail_equal` | self-loop |
| `evidence_missing` | empty span |
| `evidence_not_located` | span not an exact substring of the source chunk |
| `evidence_not_about_entities` | span mentions neither endpoint (full term or head noun ≥ 5 chars) |
| `judgement_invalid` | not ASSERTED / DISCUSSED |
| `judgement_inconsistent` | DISCUSSED but the rationale contains an assertive verb |
| `duplicate` | same `(head, relation, tail, chunk)` |

For recommendations: missing fields, type resolution, verbatim span, allowed
direction, duplicate. `direction = against` records are retained as negative
evidence and never enter a positive edge.

`account_gap` is zero for both sections, and is enforced by a gate.

---

## L4 — materialisation

**In** validated assertions and recommendations, papers, chunks, bundle  
**Out** `nodes.jsonl`, `edges.jsonl`, `evidence.jsonl`,
`negative_evidence.jsonl`, `inverted_index/paper_to_edges.jsonl`,
`graph_report.json`  
**Kind** builtin `l4_materialise`

- canonicalises endpoints (already done in L3);
- aggregates by `(head, relation, tail)`;
- computes `n_eff` / `m_eff` with the independence proxy;
- computes the Beta posterior mean and 5th/95th percentiles;
- assigns `core` / `extended` / `candidate`;
- sets `conflict_flag` when an edge is discussed in some papers and asserted in
  others;
- computes selection quantities (tail degree, specificity, conditional
  probability, lift);
- builds node coverage by scanning the corpus with the gazetteer;
- writes an inverted index `paper -> edges` (never truncated).

`graph_report.json` exposes part counts, tier counts, conflict edges,
multi-paper edges, and the number of evidence records without a span (must be 0).

---

## Command stages

Any stage can be an external command. The framework supplies:

| Variable | Value |
|---|---|
| `KG_ROOT` / `LEMON_ROOT` | repo root |
| `KG_OUT_DIR` | graph output directory |
| `KG_IN_DIR` | input directory |
| `KG_INPUT` | input file (if any) |
| `KG_STAGING_DIR` | staging directory |
| `KG_LEDGER` | ledger path |
| `KG_MODEL` | model id |
| `LLM_API_KEY` / `LLM_BASE_URL` | passed through if set |

```json
{
  "id": "chunks_production",
  "layer": "A5",
  "kind": "command",
  "command": "python",
  "args": ["scripts/prepare_chunks.py"],
  "cwd": ".",
  "expectPath": "scripts/prepare_chunks.py",
  "env": { "TARGET_WORDS": "800" },
  "timeoutMs": 3600000,
  "gates": [
    { "name": "chunks", "type": "minRows", "layer": "A5", "file": "chunks.jsonl", "min": 1 }
  ]
}
```

The script must write the same output schema. The framework does not modify it,
inject prompts into it, or read its stdout unless `capture` is true.

---

## Adding a stage

1. Add a function to the relevant module in `src/stages/`.
2. Register it in `src/stages/builtin.mjs`.
3. Add a config entry and at least one gate.
4. Add an assertion to `test/smoke.mjs` or a focused test.
5. Document the input and output schema in this file.

A stage returns:

```js
{
  metrics: { /* numbers used by gates */ },
  note: 'one line for the console'
}
```

Metrics are set on the gate context, so `ratio` and `sumIdentity` gates can read
them.
