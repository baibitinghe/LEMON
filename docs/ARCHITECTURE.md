# Architecture

## 1. Three layers, one contract boundary

LEMON is organised into three layers. The boundary between them is data, not
control flow: each layer reads files produced by the previous one and writes
files with a documented schema. A stage can therefore be replaced without
touching the framework.

| Layer | Codes | Deterministic? | Calls a model? |
|---|---|---|---|
| Literature Acquisition | A1–A5 | yes | no |
| Domain Characterisation | B1–B4 | yes | no |
| Multiagent Knowledge Construction | L1–L4 | L1, L3, L4 yes; L2 yes in behaviour, model-dependent in content | **L2 only** |
| Case-based Decision Validation | V | depends on the model under test | yes, deliberately |

"Deterministic" means: given the same inputs and the same config, the stage
produces the same output bytes. L2 is not deterministic in that sense because a
model is sampled; its *inputs* are deterministic (routing, prompts), and its
outputs are fully ledgered.

## 2. Why contracts

A free-form prompt ("extract all triples from this passage") makes three things
impossible:

- a negative rate: the model can always return more triples, and there is no
  fixed question it can decline;
- a type contract: nothing prevents a drug from being the tail of
  `has_imaging_modality`;
- a per-relation cost: one prompt per chunk cannot be attributed to a relation.

A contract fixes all three. One call asks one question: *does relation R hold
between a head of these types and a tail of these types in this passage, and is
it asserted or only discussed?* An empty list is a valid and preferred answer.

The contract also carries the return schema, including `evidence_span`. Because
the span requirement is part of the delegated task, the validator can treat a
missing or paraphrased span as a contract violation rather than a prompt
accident.

## 3. The two phases of construction

### Phase 1 — extraction (L1–L2)

```
chunks ──► gazetteer match ──► contract routing ──► one call per (chunk, contract)
                                                        │
                                                        ▼
                                             triples_raw.jsonl
```

Routing uses only the gazetteer, never a model. A chunk is eligible for a
contract when it contains at least one head-type term and one tail-type term.
Contracts are ranked by the rarity of their tail term and capped per chunk.
This makes the call volume predictable before any money is spent.

### Phase 2 — validation (L3–L4)

```
triples_raw.jsonl ──► L3 cascade ──► triples_validated.jsonl
                              └────► triples_rejected.jsonl  (reason per row)
                                         │
triples_validated.jsonl ──► L4 aggregation ──► nodes / edges / evidence
```

L3 is where a candidate becomes a knowledge claim. It checks types, endpoints,
verbatim location, entity mention, judgement consistency and duplication. A
rejected candidate is not deleted; it is written with a reason and counted.

L4 does not add claims. It aggregates the validated assertions into edges,
computes a Beta posterior per edge, assigns a tier, marks conflicts, and
compiles the evidence ledger. The graph is a view over the evidence, not a
second source of truth.

## 4. The two-layer graph

**Knowledge layer** (`nodes.jsonl`, `edges.jsonl`)

- Nodes: canonical entity surface, entity type, in/out degree, coverage.
- Edges: `(head, relation, tail)`, evidence count, papers asserting,
  papers discussing, `n_eff`/`m_eff`, posterior mean and 5th/95th percentile,
  tier, maximal evidence level, conflict flag, selection quantities
  (specificity, conditional probability, lift).

**Evidence layer** (`evidence.jsonl`)

- One record per retained assertion.
- `edge_id` points to the knowledge layer.
- `chunk_id` and `evidence_span` locate the claim in the corpus.
- Context fields (stage, histology, population), effect fields (direction,
  size, CI, n), judgement, certainty, evidence level.
- Recommendations from the guideline part (M5) carry their line, stage,
  histology, marker, strength and direction.

The link is one-directional and total: every edge has at least one evidence
record (enforced by a gate). An evidence record without an edge is allowed only
for negative guideline evidence (`negative_evidence.jsonl`).

## 5. The five parts

`M1–M4` are a disjoint topic partition of the corpus. `M5` is the guideline /
consensus subset of the same corpus and overlaps `M1–M4` by design: the same
chunk can be processed under both its topic module and the guideline
recommendation mode. `M5` never replaces the topic assignment.

This matters for counting: 94,111 evidence records in the reference graph are
not 94,111 independent observations. The framework reports part counts
separately and the docs say so.

## 6. Failure semantics

- A gate failure aborts the run by default (`--continue-on-fail` exists for
  debugging, not for production).
- A model call failure is retried, then ledgered as failed, then aborts the
  stage. The extraction stage is resumable: completed `call_id`s are skipped on
  the next run, so an interruption never re-pays for finished calls.
- A malformed model response is recorded as `json_parse_failed` with a raw
  excerpt; it is counted, not dropped.
- A missing manual decision blocks the pipeline; there is no "assume done".

## 7. What is deliberately not here

- No graph database. The artefacts are JSONL so that a reviewer can read them
  with `less`, diff them with `git`, and hash them with `sha256sum`.
- No web UI. The intended interface is the CLI and the files.
- No hidden state. Everything a run depends on is either an input file, a
  config value, the ontology bundle, or the ledger.
