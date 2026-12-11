# Adapting LEMON to your corpus

The framework is useful only if it can wrap the scripts you already have. The
`command` stage exists for that. This page describes the patterns and the
schemas a replacement must preserve.

---

## 1. Bibliography

Minimum useful columns:

```csv
title,doi,year,journal,authors,abstract,fulltext,doc_type,language,keywords,oa
```

`doi`, `eid` and normalised title form the dedupe key set. A row with none of
them is counted as `no_identifier` and excluded.

Scopus and Web of Science exports use different headers. Map them before A1, or
extend `titleOf` / `pick` in `src/stages/acquisition.mjs`. Keep the internal
record shape:

```json
{
  "pid": "PABC1234", "doi": "...", "eid": "...", "title": "...",
  "year": "2021", "journal": "...", "authors": "...",
  "abstract": "...", "doc_type": "Article", "language": "English",
  "keywords": "...", "fulltext": "...", "oa": "...", "keys": ["doi:..."]
}
```

---

## 2. Replacing a characterisation stage with Python

The safest pattern is to keep the output schema and wrap the script.

```json
{
  "id": "topics_production",
  "layer": "B2",
  "title": "BERTopic topic discovery",
  "kind": "command",
  "command": "python",
  "args": ["scripts/topic_model.py"],
  "cwd": ".",
  "expectPath": "scripts/topic_model.py",
  "capture": true,
  "timeoutMs": 7200000,
  "gates": [
    { "name": "topics_found", "type": "jsonValue", "layer": "B2",
      "file": "topics.json", "field": "n_topics", "op": ">=", "value": 2 }
  ]
}
```

`scripts/topic_model.py` should read:

- `KG_OUT_DIR/A5_corpus/papers.jsonl`
- optionally `KG_OUT_DIR/A2_screen/screened.jsonl`

and write `KG_OUT_DIR/B2_topics/topics.json`:

```json
{
  "method": "bertopic",
  "n_papers": 11219,
  "n_topics": 81,
  "outlier_docs": 412,
  "topics": [
    { "id": 0, "seed": "radiomics", "size": 640,
      "terms": ["radiomics", "texture", "nodule"],
      "pids": ["P...", "P..."] }
  ]
}
```

B3 reads `topics[].size`, `topics[].pids` and `topics[].terms`; that is the whole
contract. You can add fields; do not rename these.

The same pattern applies to B1 (`bibliometrics.json`) and B3
(`modules.json`).

---

## 3. Replacing chunking

If you already have a chunker, write `chunks.jsonl`:

```json
{
  "chunk_id": "PABC1234::fulltext::Results::0",
  "pid": "PABC1234",
  "module": null,
  "scope": "fulltext",
  "section": "Results",
  "index": 0,
  "n_words": 640,
  "n_chars": 4102,
  "text": "..."
}
```

Rules the rest of the pipeline relies on:

- `chunk_id` is unique and stable across reruns;
- `chunk_id` is the key used by evidence records and the `verbatim` gate;
- `text` is the exact text the extraction model will see;
- `section` is a human-readable label;
- `scope` is `fulltext` or `abstract`.

B4 will add `module` to each chunk based on the paper's topic module. It also
copies guideline chunks into `guideline_chunks.jsonl` with `module = "M5"`.

---

## 4. Replacing extraction

The framework's L2 is a reference implementation. If you have a tuned extractor,
replace L2 with a command that writes the same two raw files.

`triples_raw.jsonl` — one line per call:

```json
{
  "call_id": "PABC::fulltext::Results::0||treats.forward",
  "chunk_id": "PABC::fulltext::Results::0",
  "pid": "PABC",
  "module": "M2",
  "section": "Results",
  "evidence_scope": "fulltext",
  "contract_id": "treats.forward",
  "relation": "treats",
  "direction": "forward",
  "head_types": ["Therapeutic_agent", "Therapeutic_class"],
  "tail_types": ["Disease"],
  "error": null,
  "assertions": [
    {
      "head": "pembrolizumab", "tail": "nsclc",
      "judgement": "ASSERTED",
      "evidence_span": "...",
      "rationale": "...",
      "certainty": "high",
      "context_stage": null, "context_histology": null,
      "context_population": null,
      "effect_direction": null, "effect_size": null,
      "effect_ci": null, "effect_n": null
    }
  ]
}
```

`recommendations_raw.jsonl` — one line per guideline call:

```json
{
  "call_id": "PABC::fulltext::Recommendation-1::0||guideline",
  "chunk_id": "...", "pid": "PABC", "module": "M5",
  "section": "Recommendation 1", "scope": "fulltext",
  "error": null,
  "recommendations": [
    {
      "disease": "nsclc", "treatment": "osimertinib",
      "line": "first-line", "stage": "IV", "histology": null,
      "marker": "egfr mutation", "strength": "strong",
      "direction": "strong", "evidence_span": "...",
      "rationale": "...", "certainty": "high"
    }
  ]
}
```

The `call_id` convention is `chunk_id||contract_id` and `chunk_id||guideline`.
L2's resume logic depends on it.

---

## 5. Multiple graphs

Use one config per graph. Paths are resolved against `root`, so two configs can
share a bundle but write to different `outDir`s. The ledger path should also
differ; otherwise calls from different graphs are mixed.

```bash
node src/cli.mjs run --config configs/lci-kg.json
node src/cli.mjs run --config configs/breast-mri.json
```

For a multi-graph deployment, keep a single `assets/ontology/` and a single
`assets/gazetteer/` only if the domains really share them. Otherwise copy the
bundle into the graph directory and point `ontology.file` at the copy.

---

## 6. Cost control

Before paying for a full run:

```bash
node src/cli.mjs run --config configs/mine.json --dry-run   # no calls, no writes
# edit extraction.maxCalls to a small number
node src/cli.mjs run --config configs/mine.json
# inspect L2_extraction/extraction_report.json and routing_report.json
# then set maxCalls back to 0
```

The routing report is the cost model: `total_calls`, `calls_per_routed_chunk`,
`estimated_tokens_in/out`, `estimated_cost` (if prices are configured). The
dominant lever is `maxTermDfFrac`; lowering it makes routing stricter. The
second lever is `maxContractsPerChunk`.

The ledger records actual tokens per call. After a probe, multiply the mean
token counts by the planned calls for a better estimate than the routing
heuristic.

---

## 7. Local models

Any OpenAI-compatible endpoint works, including vLLM and Ollama:

```json
{
  "llm": {
    "provider": "openai",
    "model": "qwen2.5:7b-instruct",
    "baseUrl": "http://127.0.0.1:11434/v1",
    "apiKeyEnv": "OLLAMA_API_KEY",
    "concurrency": 1
  }
}
```

Ollama ignores the key but the client still requires the variable to be set;
use any non-empty value. Local models are slower and less reliable at strict
JSON; keep the `verbatim` gate and expect a higher rejection rate. Do not
lower the gate to make the numbers look better.

---

## 8. What not to adapt away

- Do not remove the `verbatim` gate. It is the framework.
- Do not make `noDrop` optional. A pipeline that cannot account for rejections
  cannot estimate its own error.
- Do not let a human stage auto-close items in production. `_allowAuto` exists
  for CI and the demo.
- Do not write model keys into a config. The client only reads environment
  variables; a key in a file is a leak waiting to be committed.
