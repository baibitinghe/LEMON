# Reproducibility

A run is reproducible when a second person, given the same inputs and the same
configuration, can obtain the same graph and can prove that the graph came from
those inputs. LEMON tries to make both halves explicit.

---

## What is recorded

Every run writes or updates:

| Artefact | What it proves |
|---|---|
| `ingest_report.json` | input file name and SHA-256 |
| `staging/llm_ledger.jsonl` | one line per model call, including failures |
| `reports/update_<stamp>.md` | pipeline definition, gates, ledger summary, input hash |
| `L3_validation/validation_report.json` | entered / kept / rejected and reasons |
| `L4_graph/graph_report.json` | node, edge, evidence and part counts |
| `B4_ontology/ontology.snapshot.json` | the exact bundle used |

The ledger line includes the stage, provider, model, attempt, latency, token
counts and a 16-character input hash (`sha256(system \0 user)`). The full prompt
is not stored because it contains publisher text; the hash plus the chunk id is
enough to locate the input.

---

## Determinism

Deterministic stages (A1–A5, B1–B4, L1, L3, L4) produce the same data given the
same inputs. They are still not byte-identical across runs because artefacts
carry `generated_at` timestamps. When comparing two runs, compare the data
files, not the timestamp fields:

```bash
node src/cli.mjs snapshot --config configs/demo.json
# run again
node src/cli.mjs snapshot --config configs/demo.json
# compare the two snapshot_*.json files; node/edge/evidence counts and edge ids
```

L2 is model-dependent. Its *inputs* are deterministic: routing is a function of
the chunk and the gazetteer, and the prompt is a function of the contract and
the candidates. Its *outputs* are not. Reproducing L2 requires the same model,
the same provider version, the same temperature and the same prompts.

The paper reports single extraction runs; it does not claim deterministic model
output. This is why the ledger, not a seed, is the reproducibility mechanism for
L2.

---

## Idempotence

A second run on the same bibliography adds nothing:

- A1 dedupes on `doi`, `eid` and normalised title;
- A2/A3/A5 are functions of their inputs;
- L2 skips `call_id`s already present in `triples_raw.jsonl` /
  `recommendations_raw.jsonl`;
- L3/L4 always recompute over the merged set.

The smoke test asserts `nodes +0, edges +0, evidence +0` on the second run.

Incremental runs use `--input new-export.csv`. New papers are appended; existing
papers are skipped by key. L2 pays only for the new chunks. L3/L4 recompute over
the union so that edge aggregation stays correct.

---

## Resumability

If L2 is interrupted, rerun the same command. Completed calls are skipped:

```
done = set(call_id in triples_raw.jsonl) ∪ set(call_id in recommendations_raw.jsonl)
queue = planned calls not in done
```

A call that failed after all retries is ledgered as failed but has no raw record;
it will be retried on the next run. This is deliberate: a transport failure
should not become a permanent hole.

---

## Verifying a released graph

Given a released graph and its bundle:

1. Check the input hash in `ingest_report.json` against the bibliography.
2. Check the ledger: number of calls, failures, model ids.
3. Re-run `lemon gates --config <config>`. It does not call a model; it only
   evaluates the artefact gates.
4. Recompute L3 from `triples_raw.jsonl` and `chunks.jsonl`; the result should
   equal the released `triples_validated.jsonl` and `triples_rejected.jsonl`.
5. Recompute L4 from the validated assertions; the result should equal the
   released nodes, edges and evidence.

Steps 4 and 5 are the practical audit: they do not require the model or the
network, only the raw outputs and the corpus chunks.

---

## What cannot be verified from artefacts alone

- whether a verbatim span actually supports its claim (needs human judgement);
- whether the source paper's conclusion was correctly represented;
- whether the model was the same version at the provider;
- whether a citation exists (needs Crossref or the publisher);
- whether a clinical decision is correct (needs a reference standard and
  clinical review).

The framework makes these questions *answerable* by keeping the span, the
locator, the ledger and the rejection reason. It does not answer them for you.

---

## Hashing a release

```bash
find . -type f -not -path './.git/*' -print0 \
  | sort -z | xargs -0 sha256sum > MANIFEST_SHA256.txt
```

Do not include `out/`, `_demo_out/`, `_demo_staging/`, ledgers containing
provider responses, or any file under `in/` that contains publisher text. The
`.gitignore` covers the common cases; review before publishing.
