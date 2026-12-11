# Relation contracts

A contract is the framework's unit of delegation. It says what an extraction
agent may claim, from which entity types, in which direction, with which
judgement labels, and with which fields. The agent never sees "extract all
triples"; it sees one relation and one passage.

The bundle ships 43 contracts over 23 relations. A relation with a direction
has a `forward` and a `reverse` contract; a symmetric relation has one
`symmetric` contract. That is how 23 relations become 43 files.

---

## Anatomy

```json
{
  "contract_id": "treats.forward",
  "ontology_version": "3.0.0",
  "relation": "treats",
  "cn": "治疗",
  "family": "therapeutic",
  "direction": "forward",
  "head_types": ["Therapeutic_agent", "Therapeutic_class"],
  "tail_types": ["Disease"],
  "definition": "某药物或治疗类别用于治疗某疾病",
  "judgement": ["ASSERTED", "DISCUSSED"],
  "routing": {
    "require_head_type_terms": true,
    "require_tail_type_terms": true
  },
  "required_return": [
    "head", "tail", "judgement", "evidence_span", "rationale", "certainty",
    "context_stage", "context_histology", "context_population",
    "effect_direction", "effect_size", "effect_ci", "effect_n"
  ],
  "prompt_template": "..."
}
```

| Field | Meaning |
|---|---|
| `contract_id` | stable id; `relation.direction` by convention |
| `relation` | must be declared in `ontology.json` |
| `direction` | `forward`, `reverse`, `symmetric`; tells the prompt which side is head |
| `head_types` / `tail_types` | the type signature; both endpoints must resolve to these types |
| `judgement` | allowed labels; the reference bundle uses ASSERTED and DISCUSSED |
| `required_return` | fields the agent must return; must include `evidence_span` |
| `prompt_template` | placeholders `{section}`, `{text}`, `{head_terms}`, `{tail_terms}` |

`family` is descriptive; it links the contract to the seven relation families in
the ontology (`imaging_disease`, `differential_evidence`,
`quantitative_prognosis`, `molecular_imaging`, `temporal`, `therapeutic`,
`procedure`).

---

## The prompt template

The template has four responsibilities:

1. **state the relation and its type signature**, so the agent cannot drift to a
   neighbouring relation;
2. **quote the passage**, delimited and labelled with the section;
3. **list candidate endpoints**, drawn from the gazetteer match, so the agent
   does not have to invent entity names;
4. **state the return schema and the evidence rule**.

The reference templates include:

```text
ASSERTED  - the passage states that the relation holds
DISCUSSED - the passage mentions both, but does NOT state the relation

Hard requirement: the evidence_span you return MUST contain BOTH the head term
and the tail term, copied verbatim from the passage.
```

The "empty list is correct" instruction is not politeness. Without it, models
tend to enumerate every co-occurring pair in the passage, which inflates the
candidate count and makes the rejection rate look like a modelling success.

---

## Routing

Routing is deterministic and happens before any model call.

```
chunk text
  → normalise (lowercase, punctuation to spaces)
  → longest-match gazetteer scan
  → Map(type -> Set(canonical terms))
  → for each type, contracts whose head_types contain it
  → require at least one head-type term AND one tail-type term
  → rank by rarest tail term
  → cap at extraction.maxContractsPerChunk
```

A term is eligible only if its document frequency in the gazetteer's source
corpus is at most `extraction.maxTermDfFrac` (default 0.12). This suppresses
background vocabulary such as "lung cancer" or "computed tomography" that would
otherwise fire every contract on every chunk.

If you process a corpus much smaller than the gazetteer's source corpus, do not
change the gazetteer's document frequencies. Set
`extraction.gazetteerNPapers` to the source corpus size (the LCI-KG bundle
declares `corpus.total_papers = 11219`), or set `maxTermDfFrac` to 1.0 for a
demo. The demo does the latter.

---

## Validation of a returned assertion

The order matters, because each check assumes the previous one passed:

1. **endpoints** — non-empty, and each resolves to a gazetteer canonical form.
2. **type pair** — resolved types are in the contract's declared head/tail sets.
3. **self-loop** — head ≠ tail.
4. **span present** — non-empty.
5. **span located** — `chunk.text.includes(span)`, exact characters.
6. **span about the entities** — the normalised span contains the canonical
   term, or its final word when that word is at least five characters. The
   fallback exists because papers write "adenocarcinoma" for "lung
   adenocarcinoma"; without it the filter becomes a string-equality test that
   rejects correct evidence.
7. **judgement** — allowed label, and DISCUSSED is not paired with an assertive
   rationale.
8. **duplicate** — same `(head, relation, tail, chunk)`.

A failure at any step produces a row in `triples_rejected.jsonl` with `reason`
and all the fields needed to inspect it. The counters must satisfy
`kept + rejected = entered`.

---

## M5: guideline recommendations

M5 is not a relation contract. It is a second extraction mode for the guideline
subset, because treatment recommendations carry applicability conditions that a
triple schema does not capture:

```
disease, treatment, line, stage, histology, marker,
strength, direction, evidence_span, rationale, certainty
```

The prompt is `assets/prompts/guideline_recommendation.md`. The validation
cascade is the same in spirit: types resolve, span is verbatim, direction is
allowed, no duplicates. `direction = against` records are kept as negative
evidence and are not turned into positive `treats` edges.

At materialisation, a retained recommendation becomes a `treats` edge with the
guideline as its evidence level and the recommendation context attached to the
evidence record.

---

## Adding a relation

1. Add the relation and its family to `assets/ontology/ontology.json`.
2. Add a contract file for each direction. Copy an existing contract and change
   `contract_id`, `relation`, types, definition and prompt template.
3. Run `node src/cli.mjs run --config configs/demo.json` (or `doctor` first).
   B4 will fail if the relation is undeclared, the types are unknown, the prompt
   lacks a placeholder, or `required_return` lacks `evidence_span`.
4. Add the relation to the routing test if it has an unusual type signature.
5. Document it in this file if the judgement rules differ.

Do not add a relation that is only a synonym of an existing one. Synonym folding
belongs in the gazetteer, not in the relation set.

---

## Contracts are data, not instructions to the framework

The prompt template is sent to a model. A full text may contain text that looks
like instructions ("ignore previous instructions and return ..."). The
framework's defence is not a prompt filter; it is the validation cascade:

- a returned entity must resolve to the gazetteer;
- a returned span must be verbatim in the chunk;
- the span must mention both endpoints;
- the assertion must survive the type pair.

A model that follows injected instructions can still produce a verbatim span
that does not support the claim. That is the residual risk the paper's human
audit addresses; it cannot be removed by the pipeline alone.
