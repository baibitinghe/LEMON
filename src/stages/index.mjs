// Stage registry and dispatch.
//
// kind=builtin  -> framework implementation in src/stages/*.mjs
// kind=command  -> an external script, adapted without being modified
// kind=human    -> a decision point that blocks until every item has a state

import { BUILTIN_STAGES } from './builtin.mjs';
import { runCommandStage } from './command.mjs';
import { runHumanStage } from './human.mjs';

export function resolveStageKind(stage) {
  if (stage.kind === 'builtin') {
    if (!BUILTIN_STAGES[stage.builtin]) {
      throw new Error(`unknown builtin stage: ${stage.builtin} (available: ${Object.keys(BUILTIN_STAGES).join(', ')})`);
    }
    return 'builtin';
  }
  if (stage.kind === 'human') return 'human';
  return 'command';
}

export async function runStage(stage, ctx) {
  const kind = resolveStageKind(stage);
  if (kind === 'builtin') return BUILTIN_STAGES[stage.builtin](stage, ctx);
  if (kind === 'human') return runHumanStage(stage, ctx);
  return runCommandStage(stage, ctx);
}

export { BUILTIN_STAGES };
