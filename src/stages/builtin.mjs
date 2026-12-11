// Built-in stage registry.
//
// Each implementation is a small, readable reference. A production pipeline
// can replace any of them with a `command` stage without changing the rest of
// the framework, the gates, or the output schema.

import { a1_ingest, a2_screen, a3_fetch, a5_corpus } from './acquisition.mjs';
import { b1_bibliometrics, b2_topics, b3_modules, b4_ontology } from './characterisation.mjs';
import { l1_plan, l2_extract, l3_validate, l4_materialise } from './construction.mjs';

export const BUILTIN_STAGES = {
  a1_ingest,
  a2_screen,
  a3_fetch,
  a5_corpus,
  b1_bibliometrics,
  b2_topics,
  b3_modules,
  b4_ontology,
  l1_plan,
  l2_extract,
  l3_validate,
  l4_materialise,
};
