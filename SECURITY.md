# Security

LEMON is a research framework. It processes untrusted literature text and sends
passages to a model endpoint. Treat the corpus as untrusted input.

## Secrets

- Model keys are read from environment variables only (`LLM_API_KEY` by default,
  or the variable named per model route).
- The framework has no code path that accepts a key from a config file.
- Do not commit `.env`, `configs/*.local.json`, ledgers, or shell history.
- If a key is ever committed: rotate it first, then remove it from history. A
  deleted file is still in the Git object store.

## Prompt injection

Full texts may contain text that looks like instructions. LEMON does not rely on
a prompt filter. Its defences are:

- the contract fixes the relation and the return schema;
- returned entities must resolve to the gazetteer;
- the evidence span must occur verbatim in the chunk;
- the span must mention both endpoints;
- the type pair must match the contract.

These checks stop a model from inventing an entity or a span. They do **not**
stop a model from returning a real span that does not support the claim. That
residual risk is addressed by human audit, not by the pipeline.

Do not run the framework as a service that returns clinical advice. It produces
research artefacts.

## Network

- `a3_fetch` can query Unpaywall when `UNPAYWALL_EMAIL` is set.
- `validate citations --online` queries Crossref.
- The OpenAI-compatible client sends prompts to the configured base URL.

No other network calls are made. The `mock` provider is fully offline.

## Reporting

Open a private security advisory on the repository, or contact the corresponding
author listed in `CITATION.cff`. Please do not open a public issue for a key leak
or an injection that bypasses validation; give a minimal reproduction.
