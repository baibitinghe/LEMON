# Changelog

## 0.1.0 - 2026-12-11

Initial public release.

- 13-stage pipeline across the literature acquisition, domain characterisation
  and multiagent knowledge construction layers.
- 43 relation contracts, 18 entity types, 23 relations in 7 families, 3,410
  gazetteer entries.
- Deterministic routing, contract-driven extraction, resumable calls, and an
  append-only model ledger.
- Evidence grounding with a verbatim gate, a rejection ledger with reasons, and
  the `kept + rejected = entered` invariant.
- Beta-posterior confidence tiers, conflict flags, independence proxy, inverted
  index, and the two-layer graph.
- Human-in-the-loop full-text recovery with terminal states and a blocking gate.
- Four-arm validation harness (A/E/G/K), paired McNemar scoring, Wilson
  intervals, fabricated-record injection, NLI and citation audit scaffolding.
- Offline demo with a synthetic corpus and a deterministic mock provider.
- Unit tests (15) and an end-to-end smoke test (45), including idempotence
  and an incremental run.
