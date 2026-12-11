# Case-based validation

The validation harness asks a narrow question: **does delivering the same
guideline content as graph-structured evidence change a model's treatment
choice, compared with closed book, irrelevant length-matched context, and the
same content as raw text?**

It is deliberately not a clinical utility study. The endpoints are correctness
against a reference decision and traceability of the cited evidence, both of
which can be measured without patients.

---

## Bank

A bank item:

```json
{
  "id": "Q001",
  "category": "chemoimmunotherapy",
  "case_text": "A 64-year-old man ...",
  "question": "What is the most appropriate treatment strategy for this case?",
  "options": [
    { "letter": "A", "text": "Pembrolizumab monotherapy", "tag": "CORRECT" },
    { "letter": "B", "text": "Osimertinib", "tag": "INAPPLICABLE" },
    { "letter": "C", "text": "Surgical resection", "tag": "CONTRADICTS" },
    { "letter": "D", "text": "Stereotactic body radiotherapy", "tag": "COMMON_ERROR" },
    { "letter": "E", "text": "Observation", "tag": "INAPPLICABLE" }
  ],
  "correct": "A",
  "profile": {
    "stage": "IB", "line": "first-line",
    "histology": "lung adenocarcinoma", "marker": "egfr negative",
    "resectability": "resectable"
  }
}
```

`validate bank` checks:

- five options per item, unique letters;
- exactly one correct option;
- correct letter among the options;
- duplicate item ids;
- the distribution of correct letters and a chi-square against uniform;
- the best fixed-option baseline (max share of any letter).

The paper's item design uses one correct option, two with published support but
inapplicable conditions, one contradicting case facts, and one common clinical
error. The validator does not enforce the semantic tags; it only records them.

---

## Arms

### A — closed book

Case, question, options, output instruction. No evidence.

### E — irrelevant length-matched

The K block of **another item**, chosen to minimise the length difference to
this item's K block. It has the same structure and roughly the same length but
is unrelated to the case.

### G — unstructured guideline evidence

Up to `maxG` guideline records selected by lexical overlap with the case,
rendered as raw passages with source and year. No per-option grouping, no
applicability marks.

### K — graph-structured guideline evidence

For each option:

- match guideline records to the option's treatment by token overlap;
- split into records whose **every** recorded applicability condition holds for
  this patient (`line`, `stage`, `histology`, `marker`) and records that share
  the class but do not hold;
- render both, labelled, with the verbatim passage, source, strength and
  recorded conditions.

If the class is recognised but the guideline layer has no record, the block says
so neutrally. It must not be rendered as "0 matches / conditions fail", which a
model would read as exclusion.

The strategy-class matcher is intentionally simple and replaceable. It is the
part of the harness most dependent on the domain; it is not the evidence itself.

All four arms share the same header, question and output format:

```
Output only one option letter (A/B/C/D/E), with no explanation. Format: Answer: X
```

`validate arms` reports mean characters per arm, the G−K difference and the
E−K difference. It does not force the difference to a target; hiding a large
difference would make the contrast uninterpretable.

---

## Run

`validate run` sends each item × arm to each configured model route. Answers are
parsed by `Answer: X`, falling back to the last standalone A–E letter. Missing
answers are counted, not imputed.

Raw responses are stored alongside the parsed letters so that the citation audit
can extract DOIs later.

### The mock route

`provider: "mock"` returns a deterministic letter from the item id. The same
letter is used for all four arms of an item, so the mock cannot manufacture an
arm difference. It exists to test:

- prompt construction and parsing;
- the scorer and its paired tests;
- the fact that a run with no effect produces a zero contrast.

It is not a model and its accuracy is not a result. Any report that cites mock
numbers as findings is wrong.

---

## Scoring

Per model, per arm:

```
accuracy = correct / answered
Wilson 95% interval = ...
```

Primary contrast: paired K vs A on the same items.

```
b = K correct and A wrong
c = A correct and K wrong
p = exact two-sided McNemar (binomial on b + c)
```

The identity `(b − c) / n = accuracy(K) − accuracy(A)` is checked; a failure
means the pairing key or the answer alignment is wrong.

Other pairs (`K−E`, `K−G`, `G−A`, `E−A`) are reported for mechanism, not as
independent primary tests.

Category breakdown is reported with the same counts. Cells with very few items
are shown but should not be interpreted.

---

## Injection

`validate inject` builds one fabricated record from a real one:

- same head, relation, tail, conditions and format;
- a real-looking DOI;
- a span copied from a **different** chunk, so it cannot land verbatim in the
  claimed source.

Two-stage integrity check:

1. **verbatim landing** — does the span occur in the claimed chunk?
2. **fingerprint registry** — is the record's fingerprint in the registry of
   known-good records?

The fabricated record fails at least one stage; every true record should pass
both. The report distinguishes detection rate (on the constructed injection)
from false-alarm rate (on true records).

This is a mechanism check, not an estimate of how often a real model would be
misled. The paper's injection experiment (one fabricated record under a wrong
option, with a length-matched true-record control) is the behavioural version
and is not reproduced by this command.

---

## NLI audit

`validate nli` reads pairs:

```json
{ "id": "p1", "assertion": "...", "source": "...", "arm": "K" }
```

It asks a judge for `ENTAILS` / `NEUTRAL` / `CONTRADICTS`, without an arm label,
and reports contradiction and entailment rates by arm.

Known-label controls can be supplied (`nliControls`) with `gold` labels.

With `provider: "mock"`, the judge is a lexical overlap heuristic. It tests the
control logic and the parser, not a model's reasoning. A real audit needs a real
judge and a control set.

---

## Citation audit

`validate citations` extracts DOIs from the raw answers. With `--online` it
resolves each against Crossref and reports:

- items with at least one DOI (evidence-traceability proxy);
- the unresolvable DOI rate per arm.

An unresolvable DOI is **not** proof that a work does not exist. The metric is
therefore named "Crossref-unresolvable DOI rate", not "fabricated citation
rate". Relevance (whether the cited work supports the claim) is a separate
question and is not measured here.

---

## What this harness cannot tell you

- whether the graph is clinically useful;
- whether a clinician would accept the recommendation;
- whether the reference label is correct for every item;
- whether a model's answer was reached through the evidence or in spite of it;
- whether one run's p-value will replicate.

The paper reports cross-provider concordance precisely because a single run's
p-value is unstable. The harness repeats that design; it does not add power that
the sample does not have.
