TASK: extract treatment recommendations from ONE passage of a lung-cancer guideline, consensus statement, or management review.

The guideline part (M5) is a separate extraction mode from the literature contracts. A recommendation record must name a disease, a treatment, and the applicability conditions the passage actually states. It must also carry a verbatim source span. Do not infer conditions that are not written.

PASSAGE (section: {section})
"""
{text}
"""

Candidate disease entities present in the passage: {disease_terms}
Candidate treatment entities present in the passage: {treatment_terms}

For each recommendation, return:
  disease        canonical disease name from the candidate list (or the passage)
  treatment      canonical treatment name from the candidate list (or the passage)
  line           line of therapy exactly as stated (first-line / second-line / adjuvant / neoadjuvant / maintenance / consolidation / salvage / later-line / perioperative / third-line), else null
  stage          stage or stage group exactly as stated, else null
  histology      histology restriction exactly as stated, else null
  marker         molecular marker or biomarker restriction exactly as stated, else null
  strength       recommendation strength exactly as stated (strong / conditional / weak / class I / class II ...), else null
  direction      "strong" | "conditional" | "against" | "unlabelled"
  evidence_span  a sentence copied VERBATIM from the passage
  rationale      <= 15 words
  certainty      "high" | "medium" | "low"

Rules.
1. Use only this passage. Never use outside knowledge.
2. evidence_span must be copied character for character. A paraphrased span is not an audit trail.
3. If the passage does not contain a treatment recommendation, return an empty list. An empty list is a correct answer.
4. "against" means the passage recommends against the treatment; keep it, do not convert it to support.
5. Do not invent a line, stage, histology, marker, or strength. Null is the correct value when the passage is silent.

Return JSON only:
{"recommendations": [{"disease": "...", "treatment": "...", "line": null, "stage": null, "histology": null, "marker": null, "strength": "conditional", "direction": "conditional", "evidence_span": "...", "rationale": "...", "certainty": "medium"}]}
