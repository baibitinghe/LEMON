# Assets

This directory holds the ontology bundle used by the framework. It is data, not
code; replacing it with a compatible bundle is the intended way to apply LEMON
to another domain.

| Path | Contents |
|---|---|
| `ontology/ontology.json` | 18 entity types, 23 relations, 7 relation families, evidence levels, materialisation rules |
| `ontology/contracts/*.json` | 43 relation contracts; one per relation direction, with prompt templates |
| `gazetteer/gazetteer.jsonl` | 3,410 canonical terms with entity type, document frequency, rule provenance and aliases |
| `prompts/guideline_recommendation.md` | the M5 guideline-recommendation prompt |

## Provenance

The bundle is the LCI-KG ontology (version 3.0.0) used in the paper. It is
released with the paper's reproducibility package under the MIT licence. The
gazetteer's `df` values are document frequencies measured on the 11,219-paper
corpus; they are **not** frequencies of any corpus you may process later. See
`extraction.gazetteerNPapers` and `extraction.maxTermDfFrac` in
[docs/CONFIG.md](../docs/CONFIG.md).

## Bundle validity

`b4_ontology` validates the bundle before any model is called:

- every contract references a declared relation and declared entity types;
- every relation has at least one contract;
- every prompt template contains `{text}`, `{head_terms}`, `{tail_terms}`;
- every `required_return` includes `evidence_span`;
- gazetteer terms have known types and no duplicates.

A bundle that fails any of these stops the pipeline.

## Adding terms

Gazetteer terms can be added without changing code. Prefer the canonical form
used in the literature. Put spelling variants in `aliases`; do not add a second
canonical term for the same concept.
