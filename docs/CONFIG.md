# Configuration reference

A config is JSON (or an `.mjs` module exporting a default object). Paths are
resolved against `root`, not against the config file's directory.

```json
{
  "name": "my-graph",
  "root": "..",
  "paths": {
    "inputFile": "in/bibliography.csv",
    "outDir": "out/my-graph",
    "stagingDir": "out/my-graph/_staging",
    "reportsDir": "out/my-graph/reports",
    "assetsDir": "assets"
  },
  "ontology": {
    "file": "assets/ontology/ontology.json",
    "contractsDir": "assets/ontology/contracts",
    "gazetteer": "assets/gazetteer/gazetteer.jsonl"
  },
  "llm": { "...": "..." },
  "extraction": { "...": "..." },
  "dedupeKeys": ["doi", "eid", "title_norm"],
  "modules": [{ "id": "M1", "label": "..." }],
  "pipeline": [ "..." ],
  "layerGates": { "L4": [ "..." ] },
  "validation": { "...": "..." }
}
```

---

## `paths`

| Key | Default | Meaning |
|---|---|---|
| `inputFile` | none | bibliography export; `--input` overrides |
| `outDir` | `out` | graph directory |
| `stagingDir` | `staging` | transient state |
| `reportsDir` | `reports` | Markdown change reports |
| `assetsDir` | `assets` | prompts (and any other assets) |
| `sub` | per-layer defaults | directory name for each layer |

Default layer directories: `A1_ingest`, `A2_screen`, `A3_fetch`,
`A4_recovery`, `A5_corpus`, `B1_bibliometrics`, `B2_topics`, `B3_modules`,
`B4_ontology`, `L1_routing`, `L2_extraction`, `L3_validation`, `L4_graph`,
`V_validation`.

---

## `ontology`

| Key | Default | Meaning |
|---|---|---|
| `file` | `assets/ontology/ontology.json` | entity types, relations, families |
| `contractsDir` | `assets/ontology/contracts` | one JSON file per contract |
| `gazetteer` | `assets/gazetteer/gazetteer.jsonl` | canonical terms with type and df |

The bundle is validated at B4 before any model call. A bundle is invalid if:

- an entity type, relation or family is missing;
- a contract references an unknown relation or type;
- a contract has no `head_types` / `tail_types`;
- `prompt_template` lacks `{text}`, `{head_terms}` or `{tail_terms}`;
- `required_return` lacks `evidence_span`;
- a gazetteer term has an unknown type or duplicates another term.

A relation with no contract is reported, and the example config gates on
`missing_contract_relations_count == 0`.

---

## `llm`

| Key | Default | Meaning |
|---|---|---|
| `provider` | `openai` | `openai` (any OpenAI-compatible endpoint) or `mock` |
| `model` | `gpt-4o-mini` | model id sent to the endpoint |
| `baseUrl` | none | endpoint root; environment variable takes precedence |
| `baseUrlEnv` | `LLM_BASE_URL` | name of the env var holding the base URL |
| `apiKeyEnv` | `LLM_API_KEY` | name of the env var holding the key |
| `concurrency` | 4 | parallel calls |
| `temperature` | 0 | sampling temperature |
| `maxTokens` | 4096 | max output tokens |
| `maxRetries` | 3 | retries per call, exponential backoff |
| `timeoutMs` | 120000 | per-call timeout |
| `ledger` | `staging/llm_ledger.jsonl` | append-only call ledger |
| `priceInPer1k` / `priceOutPer1k` | 0 | optional cost estimate |

The base URL is used as `${baseUrl}/chat/completions`.

**Secrets are read from environment variables only.** A key in a config file is
a bug; the framework has no code path that accepts one.

`provider: "mock"` needs no key. It is deterministic and evidence-grounded, as
described in [VALIDATION.md](VALIDATION.md).

---

## `extraction`

| Key | Default | Meaning |
|---|---|---|
| `maxTextChars` | 6000 | characters of chunk text sent to the model |
| `maxTermsPerSide` | 18 | candidate endpoint cap per side |
| `maxContractsPerChunk` | 6 | contract cap per chunk |
| `maxTermDfFrac` | 0.12 | discard gazetteer terms present in more than this fraction of the source corpus |
| `gazetteerNPapers` | 0 | source corpus size for the df fraction; 0 means use the ontology's `corpus.total_papers` |
| `maxChunks` | 0 | debug cap; 0 means all |
| `maxCalls` | 0 | debug cap on extraction calls; 0 means all |

The df filter is the main cost control. Raising it increases recall and cost.
For a small demo corpus, set it to 1.0; otherwise the gazetteer's corpus-scale
frequencies make almost everything ineligible.

---

## `pipeline`

Array of stage objects. Order within a layer is config order; the layer order is
fixed (`A1 … A5, B1 … B4, L1 … L4, V`).

```json
{
  "id": "extract",
  "layer": "L2",
  "title": "contract-driven extraction",
  "kind": "builtin",
  "builtin": "l2_extract",
  "needsModel": true,
  "gates": [ "..." ]
}
```

| Key | Applies to | Meaning |
|---|---|---|
| `id` | all | unique stage id |
| `layer` | all | one of the 14 layer codes |
| `title` | all | console label |
| `kind` | all | `builtin`, `command`, `human` |
| `builtin` | builtin | function name from `src/stages/builtin.mjs` |
| `command`, `args`, `cwd`, `env`, `capture`, `timeoutMs`, `expectPath` | command | external script |
| `fromLayer`, `from`, `pendingValue`, `statusField`, `worklist`, `ledger`, `onUndecided`, `terminalStates`, `generateWorklist`, `instruction` | human | see A4 in [PIPELINE.md](PIPELINE.md) |
| `needsModel` | all | declares that the stage calls a model; used by `doctor` and the console |
| `gates` | all | stage gates |

`onUndecided = auto` requires `"_allowAuto": true`. This is intentional friction:
silently closing open items is acceptable for a demo and unacceptable for a
production graph.

---

## Gates

```json
{ "name": "verbatim_pass", "type": "verbatim", "layer": "L3",
  "file": "triples_validated.jsonl", "field": "evidence_span", "min": 0.985 }
```

`layer` + `file` resolve relative to `outDir`; `abs` can be used for an absolute
path. A gate without `layer` resolves against the repo root.

| Type | Parameters | Pass condition |
|---|---|---|
| `exists` | `file` | file exists |
| `minRows` | `file`, `min` | at least `min` non-empty lines |
| `fieldRate` | `file`, `field`, `min`, `allowEmpty` | field present in `min` fraction |
| `statusRate` | `file`, `field`, `value`, `min` | value present in `min` fraction |
| `uniqueKeys` | `file`, `key[]` | composite key unique |
| `sumIdentity` | `a`, `b`, `c`, `tolerance` | metric a = b + c |
| `noDrop` | `kept`, `rejected`, `entered` | kept + rejected = entered; every rejection has a reason |
| `verbatim` | `file`, `field`, `min`, `chunkIdField` | span occurs verbatim in the chunk |
| `ratio` | `numerator`, `denominator`, `min` | metric ratio ≥ min |
| `jsonValue` | `file`, `field`, `op`, `value` | numeric field satisfies op (`<=`, `>=`, `==`, `<`, `>`, `!=`) |

`jsonValue` reads a dotted path (`parts.M5`). `fieldRate` with
`allowEmpty: true` is for universal statements: with zero rows the statement is
vacuously true. Do not use `allowEmpty` to hide an empty artefact.

`verbatim` uses `chunkIdField` (default `chunk_id`) to find the source text. It
does not fall back to the paper id: a span must match the chunk it claims.

---

## `layerGates`

Gates evaluated after the last stage of a layer, before the next layer starts.

```json
{
  "layerGates": {
    "L4": [{ "name": "evidence_nonempty", "type": "minRows",
             "layer": "L4", "file": "evidence.jsonl", "min": 1 }]
  }
}
```

---

## `validation`

| Key | Meaning |
|---|---|
| `bank` | question bank (`.jsonl` or `.json` with `items`) |
| `outDir` | validation artefacts |
| `records` | guideline records used by the K/G arms; default `L3_validation/recommendations_validated.jsonl` |
| `chunks` | chunks used by the injection check |
| `arms` | arms to build; default `["A","E","G","K"]` |
| `maxG` | guideline passages in the G block |
| `models` | model routes for `validate run` |
| `nliPairs`, `nliControls` | files for `validate nli` |

A model route:

```json
{ "label": "DeepSeek", "provider": "openai", "model": "deepseek-chat",
  "apiKeyEnv": "LLM_API_KEY_DEEPSEEK", "baseUrlEnv": "LLM_BASE_URL_DEEPSEEK" }
```

Different routes can use different keys and endpoints, which is how the
three-provider contrast is run without changing the framework.

---

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `LLM_API_KEY` | default client | key |
| `LLM_BASE_URL` | default client | OpenAI-compatible base URL |
| `LLM_API_KEY_<NAME>` / `LLM_BASE_URL_<NAME>` | validation routes | per-model credentials |
| `UNPAYWALL_EMAIL` | A3 | polite-pool email for Unpaywall |
| `NO_COLOR` | console | disable ANSI colours |

---

## CLI

```text
lemon doctor   --config <file>
lemon plan     --config <file>
lemon run      --config <file> [--input <file>] [--dry-run] [--continue-on-fail]
lemon gates    --config <file>
lemon snapshot --config <file>
lemon stages
lemon validate <bank|arms|run|score|inject|nli|citations> --config <file> [--online]
```

Exit codes: `0` success, `1` gate/stage failure or validation failure, `2`
config error.

`--dry-run` prints the plan and writes nothing. It does not execute stages, so
no metrics are produced and no gates are evaluated.
