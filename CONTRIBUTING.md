# Contributing

Thanks for taking the time. The framework is small and deliberately plain:
zero runtime dependencies, Node ESM, no build step.

## Setup

```bash
git clone https://github.com/baibitinghe/LEMON.git
cd LEMON
node --version      # must be >= 18
node test/unit.mjs
node test/smoke.mjs
```

No `npm install` is needed. `npm test` runs both suites.

## What makes a good change

- **A failing test first.** Add an assertion to `test/unit.mjs` for a pure
  function, or to `test/smoke.mjs` for pipeline behaviour.
- **A schema that does not drift.** If you add a field, document it in
  `docs/PIPELINE.md` and, if it is a gate target, in `docs/CONFIG.md`.
- **No silent drop.** Any new filter must write a reason for every rejected row
  and must keep the `kept + rejected = entered` invariant.
- **No new dependency** unless there is no reasonable way to do it in the
  standard library. The framework's portability is a feature.

## Adding a relation contract

1. Add the relation and family to `assets/ontology/ontology.json`.
2. Add `contracts/<relation>.<direction>.json` for each direction.
3. Run `node src/cli.mjs run --config configs/demo.json`; B4 validates the
   bundle before any model call.
4. Add a routing test if the type signature is unusual.
5. Update `docs/CONTRACTS.md` if the judgement rules differ.

## Adding a stage

1. Implement it in `src/stages/`.
2. Register it in `src/stages/builtin.mjs`.
3. Add a config entry and at least one gate.
4. Add a smoke assertion.
5. Document input, output and metrics.

## Style

- ES modules, two-space indent, single quotes, semicolons.
- Comments explain *why*, not *what*. Delete a comment that only repeats the
  code.
- Deterministic code: no `Math.random`, no clock value that changes a data file.
- Errors should name the file and the invariant, not just fail.

## Data and secrets

- Never commit API keys, `.env` files, publisher PDFs, or full-text corpora.
- Model keys are read from environment variables only.
- If you find a key in the repository, treat it as compromised and rotate it.
  See [SECURITY.md](SECURITY.md).

## Pull requests

- Keep the diff focused. A contract fix should not also reformat the codebase.
- State what you ran: `node test/unit.mjs`, `node test/smoke.mjs`, and the demo
  output line (`gates: 33/33 passed`).
- If you changed a gate or a schema, say which downstream stage is affected.
