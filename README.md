# LEMON

**Contract-driven multi-agent framework for building evidence-traceable medical knowledge graphs.**

[![CI](https://github.com/baibitinghe/LEMON/actions/workflows/ci.yml/badge.svg)](https://github.com/baibitinghe/LEMON/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](package.json)

LEMON turns a bibliography into a two-layer knowledge graph in which **every retained assertion is locatable to a verbatim span of its source**, every rejection is booked by reason, and the graph's effect on a decision task can be tested with controlled arms.

The reference instantiation is the lung-cancer imaging graph **LCI-KG** (11,219 papers, 3,079 nodes, 25,939 edges, 94,111 evidence records). This repository contains the framework, the ontology bundle (18 entity types, 23 relations in 7 families, 43 relation contracts, 3,410 gazetteer entries), and a small synthetic corpus that runs end to end offline.

[中文说明](README.zh-CN.md)

> The frozen LCI-KG corpus and the validation datasets are **not** redistributed here: the underlying full texts are subject to publisher terms. This repo is the method and the machinery, plus a runnable demo.

---

## Why this exists

Three failures recur in LLM-built medical knowledge graphs:

1. **A triple is not evidence.** A model can produce `drug X treats disease Y` without a span that says so. LEMON makes the span a hard requirement and re-checks it character by character.
2. **Dropped candidates disappear.** Pipelines filter silently, so nobody can estimate a false-rejection rate. LEMON writes every rejection with a reason and enforces `kept + rejected = entered`.
3. **"The graph helped" is not a result.** Without controls, a gain can come from extra context, extra length, or a different prompt. LEMON ships a four-arm harness (closed book / irrelevant length-matched / raw guideline / graph-structured) with paired scoring.

Three design rules follow:

- **Only one layer calls a model at corpus scale.** Acquisition, characterisation, validation and materialisation are deterministic programs, so reruns are reproducible and costs are predictable.
- **Contracts, not free-form prompts.** Each relation contract fixes head/tail types, direction, judgement labels, required return fields, and the prompt template.
- **Quality is part of the pipeline.** Gates are machine-decidable; a failed gate stops the run.

---

## Architecture

```mermaid
flowchart LR
  BIB[bibliography] --> A1[A1 ingest]
  A1 --> A2[A2 screen]
  A2 --> A3[A3 fetch]
  A3 -->|missing| A4[A4 human recovery]
  A3 --> A5[A5 corpus + chunks]
  A4 --> A5
  A5 --> B1[B1 bibliometrics]
  B1 --> B2[B2 topics]
  B2 --> B3[B3 modules M1-M5]
  B3 --> B4[B4 ontology + contracts]
  B4 --> L1[L1 routing]
  L1 --> L2[L2 extraction<br/>model calls]
  L2 --> L3[L3 evidence grounding<br/>adjudication]
  L3 --> L4[L4 materialisation<br/>tiers + evidence ledger]
  L4 --> V[V validation<br/>A/E/G/K arms]

  subgraph ACQ[Literature Acquisition Layer]
    A1; A2; A3; A4; A5
  end
  subgraph CHA[Domain Characterisation Layer]
    B1; B2; B3; B4
  end
  subgraph CON[Multiagent Knowledge Construction Layer]
    L1; L2; L3; L4
  end
```

The three layers are the paper's three layers. The construction layer has two phases: **extraction** (L1–L2) and **validation** (L3–L4).

---

## Quick start

Requirements: Node.js 18 or newer. No dependencies, no build step, no API key.

```bash
git clone https://github.com/baibitinghe/LEMON.git
cd LEMON

node src/cli.mjs doctor --config configs/demo.json
node src/cli.mjs plan   --config configs/demo.json
node src/cli.mjs run    --config configs/demo.json
node test/unit.mjs
node test/smoke.mjs
```

The demo runs the whole pipeline on a synthetic 13-paper corpus and finishes with all 33 gates passing. Typical output:

```text
43 nodes / 60 edges / 74 evidence records
(M1 40, M2 7, M3 17, M4 5, M5 5)
gates: 33/33 passed
```

A second run is idempotent: `nodes +0, edges +0, evidence +0`.

Then run the validation harness:

```bash
node src/cli.mjs validate bank  --config configs/demo.json
node src/cli.mjs validate arms  --config configs/demo.json
node src/cli.mjs validate run   --config configs/demo.json
node src/cli.mjs validate score --config configs/demo.json
node src/cli.mjs validate inject --config configs/demo.json
```

> **The demo uses the `mock` provider.** The mock is not a language model: it finds a sentence containing both candidate endpoints and returns it as the evidence span. It exists so that contract routing, verbatim grounding and scoring can be tested offline and deterministically. Its accuracy is a plumbing check, **not a scientific result**. The four-arm mock deliberately answers the same letter for all arms of an item, so the measured contrast is exactly zero.

---

## What the pipeline produces

| Layer | Directory | Main artefacts |
|---|---|---|
| A1 | `A1_ingest/` | `records.jsonl`, `ingest_report.json` |
| A2 | `A2_screen/` | `screened.jsonl`, `screening_rejected.jsonl`, `screening_report.json` |
| A3 | `A3_fetch/` | `fetched.jsonl`, `fetch_report.json` |
| A4 | `A4_recovery/` | `worklist.csv`, `decision_ledger.jsonl`, `recovery_report.json` |
| A5 | `A5_corpus/` | `papers.jsonl`, `chunks.jsonl`, `corpus_report.json` |
| B1 | `B1_bibliometrics/` | `bibliometrics.json` |
| B2 | `B2_topics/` | `topics.json` |
| B3 | `B3_modules/` | `modules.json`, `paper_modules.json`, `guideline_papers.jsonl` |
| B4 | `B4_ontology/` | `ontology.snapshot.json`, `contracts/`, `gazetteer.jsonl`, `guideline_chunks.jsonl`, `bundle_report.json` |
| L1 | `L1_routing/` | `routing_report.json` |
| L2 | `L2_extraction/` | `triples_raw.jsonl`, `recommendations_raw.jsonl`, `extraction_report.json` |
| L3 | `L3_validation/` | `triples_validated.jsonl`, `triples_rejected.jsonl`, `recommendations_validated.jsonl`, `validation_report.json` |
| L4 | `L4_graph/` | `nodes.jsonl`, `edges.jsonl`, `evidence.jsonl`, `inverted_index/`, `graph_report.json` |
| V | `V_validation/` | `arms.jsonl`, `results_*.json`, `score_report.md`, `injection_report.json` |

### The two layers

- **Knowledge layer** — canonical entities and relations, each edge carrying a Beta posterior, a confidence tier (`core` / `extended` / `candidate`), a conflict flag, and the set of asserting papers.
- **Evidence layer** — one record per retained assertion: verbatim span, chunk locator, paper, module, section, judgement (`ASSERTED` / `DISCUSSED`), certainty, context fields, and evidence level.

An edge is not a claim that the relation is true; it is a claim that the corpus supports it, with the support attached.

---

## Contracts

A contract is a JSON file. It is the unit of delegation to an extraction agent.

```json
{
  "contract_id": "treats.forward",
  "relation": "treats",
  "direction": "forward",
  "head_types": ["Therapeutic_agent", "Therapeutic_class"],
  "tail_types": ["Disease"],
  "judgement": ["ASSERTED", "DISCUSSED"],
  "required_return": ["head", "tail", "judgement", "evidence_span", "rationale", "certainty"],
  "prompt_template": "... PASSAGE ... {text} ... {head_terms} ... {tail_terms} ..."
}
```

Routing is deterministic: a chunk is sent to a contract only if it contains at least one gazetteer term of a head type **and** one of a tail type. The most specific contracts win. One model call is one chunk × one contract.

The validation cascade then applies, in order:

1. endpoints resolve to gazetteer terms of the declared types;
2. head ≠ tail;
3. an evidence span exists;
4. the span occurs **verbatim** in the source chunk;
5. the span mentions both endpoints;
6. the judgement is one of the allowed labels and is consistent with the rationale;
7. the assertion is not a duplicate of the same `(head, relation, tail, chunk)`.

Everything that fails is written to `triples_rejected.jsonl` with a reason.

---

## Gates

Ten machine-decidable gate types are available; any failure stops the run.

| Type | What it asserts |
|---|---|
| `exists` | a file exists |
| `minRows` | a JSONL file has at least N rows |
| `fieldRate` | a field is present in at least X% of rows (`allowEmpty` for universal statements) |
| `statusRate` | rows with `field=value` reach X% |
| `uniqueKeys` | a composite key is unique |
| `verbatim` | evidence spans occur verbatim in their source chunks |
| `noDrop` | kept + rejected = entered, and every rejection is attributed |
| `sumIdentity` | two metrics sum to a third |
| `ratio` | numerator / denominator ≥ threshold |
| `jsonValue` | a numeric field in a JSON report satisfies an operator |

The central gate is `verbatim`. A paraphrased span is not an audit trail.

---

## Confidence tiers

Each edge is a Bernoulli whose truth is updated by its evidence:

```text
n_eff = sum of evidence weights over papers that ASSERT
m_eff = sum of evidence weights over papers that DISCUSS but do not assert

posterior = Beta(1 + n_eff, 1 + m_eff)

tier = core       if 5th percentile >= 0.80
       extended   if 5th percentile >= 0.50
       candidate  otherwise
```

Papers are clustered by `(first author, journal, two-year bucket)` and each cluster contributes only its strongest member. This is an **independence proxy**, declared as such: the corpus carries citation counts, not a citation graph. The tier is an internal confidence stratum, not a clinical evidence grade.

---

## Validation harness

| Command | Purpose |
|---|---|
| `validate bank` | structural checks: five options, one correct, position bias, fixed-option baseline |
| `validate arms` | build A / E / G / K prompts; report character lengths and G−K / E−K differences |
| `validate run` | answer the prompts with the configured model(s) |
| `validate score` | accuracy per arm, paired McNemar exact test, Wilson intervals, category breakdown |
| `validate inject` | inject a fabricated record; two-stage integrity check (verbatim landing + fingerprint registry) |
| `validate nli` | blinded entailment audit of assertion/source pairs |
| `validate citations` | extract cited DOIs and optionally resolve them against Crossref |

Arm definitions:

- **A** closed book: case and options only.
- **E** irrelevant-context control: another case's matched block, chosen to be the closest in length.
- **G** unstructured guideline evidence: relevant guideline records as raw text.
- **K** graph-structured evidence: records grouped per option, with applicability conditions marked as holding or not holding for this patient.

All four share the header, question and output instruction. The arms report prints the length differences instead of hiding them.

---

## Using it on your own corpus

1. Put a bibliography export at `in/bibliography.csv` (or `.jsonl`). Recognised columns include `title`, `doi`, `eid`, `year`, `journal`, `authors`, `abstract`, `fulltext`, `doc_type`, `language`, `keywords`, `oa`.
2. Copy `configs/lci-kg.example.json` to `configs/mine.json` and edit the paths.
3. Run `doctor`, then `run`.
4. If a manual-recovery gate blocks, open `A4_recovery/worklist.csv`, fill `state/by/at/note`, save it as the decision ledger, and rerun.
5. For a production characterisation stack (BERTopic, c-TF-IDF, networkx strategic map), replace B1–B3 with `command` stages. The output schema is unchanged; see [docs/PIPELINE.md](docs/PIPELINE.md).

```json
{
  "id": "topics_production",
  "layer": "B2",
  "kind": "command",
  "command": "python",
  "args": ["scripts/topic_model.py", "--in", "${KG_OUT_DIR}/A5_corpus/papers.jsonl",
           "--out", "${KG_OUT_DIR}/B2_topics/topics.json"],
  "expectPath": "scripts/topic_model.py"
}
```

The framework injects `KG_ROOT`, `KG_OUT_DIR`, `KG_IN_DIR`, `KG_INPUT`, `KG_STAGING_DIR` and `KG_LEDGER`; it never rewrites the script.

---

## Repository layout

```text
LEMON/
  src/
    cli.mjs                  command line
    config.mjs               config loading and validation
    orchestrator.mjs         order, gates, ledger, report
    gates.mjs                ten gate types
    ontology.mjs             bundle loading, gazetteer, routing
    incremental.mjs          dedupe keys, input fingerprints
    report.mjs               snapshot / diff / Markdown report
    util.mjs                 zero-dependency helpers
    llm/
      client.mjs             OpenAI-compatible + deterministic mock
      ledger.mjs             append-only call ledger
    stages/
      acquisition.mjs        A1, A2, A3, A5
      characterisation.mjs   B1-B4
      construction.mjs       L1-L4 (the core)
      human.mjs              A4 human-in-the-loop
      command.mjs            external-script adapter
    validation/
      bank.mjs arms.mjs run.mjs score.mjs inject.mjs nli.mjs citation.mjs
  assets/
    ontology/ontology.json   18 entity types, 23 relations, 7 families
    ontology/contracts/      43 relation contracts with prompt templates
    gazetteer/gazetteer.jsonl 3,410 canonical terms
    prompts/                 guideline recommendation prompt
  configs/
    demo.json                offline, runnable
    lci-kg.example.json      production-shaped example
  examples/
    demo-list.jsonl          synthetic bibliography
    demo-bank.jsonl          synthetic 12-item question bank
  docs/                      architecture, pipeline, contracts, config, validation
  test/
    unit.mjs                 15 deterministic checks
    smoke.mjs                45 end-to-end checks
```

---

## Status and limits

**Implemented**

- 13-stage pipeline with deterministic stage semantics, resumable extraction, and idempotent reruns.
- 43 relation contracts, 3,410-term gazetteer, 18-type ontology; bundle validated at B4.
- Evidence grounding, rejection ledger, Beta-posterior tiers, conflict flags, inverted index.
- Human-in-the-loop recovery with terminal states and a blocking gate.
- Four-arm validation harness, paired scoring, injection check, NLI and citation audit scaffolding.

**Deliberately not claimed**

- This repository does **not** reproduce the paper's LCI-KG numbers; the corpus is not redistributed.
- B1–B3 are small reference implementations. The production stack is a `command` adapter.
- The mock provider is not a model. It cannot produce scientific results.
- NLI and citation audits require a real model and, for Crossref, network access.
- A single model call can still return a span that is verbatim but does not support the claim; that is what the 200-edge human audit in the paper is for, and it is outside this repository.

---

## Documentation

| Document | Read it for |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | three layers, two construction phases, two-layer graph, failure semantics |
| [Pipeline](docs/PIPELINE.md) | every stage's input, output, gates and metrics |
| [Contracts](docs/CONTRACTS.md) | contract anatomy, routing, validation cascade, M5, adding a relation |
| [Configuration](docs/CONFIG.md) | every config field, all ten gate types, CLI |
| [Validation](docs/VALIDATION.md) | four arms, matching, scoring, injection, NLI, citations |
| [Reproducibility](docs/REPRODUCIBILITY.md) | hashes, ledger, idempotence, resume, verifying a release |
| [Adapting](docs/ADAPTING.md) | wrapping your own scripts, schemas, multiple graphs, local models |

## Data and code availability

The framework code is MIT-licensed. The ontology, relation contracts and gazetteer are released with the paper's reproducibility package. The LCI-KG corpus, full-text chunk store and validation datasets are available under the terms described in the paper; the full texts themselves remain subject to publisher terms.

If you use LEMON, cite the paper (see [CITATION.cff](CITATION.cff)).

---

## License

MIT. See [LICENSE](LICENSE).
