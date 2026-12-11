# Examples

The example data is **synthetic**. It is written for this repository to exercise
the pipeline; it is not a sample of the LCI-KG corpus and must not be used to
estimate any clinical or bibliometric quantity.

| File | Purpose |
|---|---|
| `demo-list.jsonl` | 17 bibliography rows: 12 eligible papers, one duplicate, one non-English, one pre-2015, one retracted, one without an imaging term |
| `demo-bank.jsonl` | 12 case-based treatment questions, five options each, with category and patient profile |

The corpus covers the kinds of evidence the graph is designed to hold: CT and
PET/CT findings, ground-glass opacity and radiomics, tuberculosis and pneumonia
mimics, EGFR-mutant adenocarcinoma, pembrolizumab and durvalumab therapy, and a
guideline and a consensus statement (the M5 subset).

Two papers are abstract-only, so A3 routes them to manual recovery and A4 must
close them before A5 can run. The demo config uses `onUndecided: "auto"` for
that step; production configs use `"block"`.

The bank's options use semantic tags (`CORRECT`, `INAPPLICABLE`, `CONTRADICTS`,
`COMMON_ERROR`) for readability. The validator only requires exactly one
`CORRECT`; the tags are not used as labels by the scorer.
