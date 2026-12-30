// @ts-nocheck — alint calibration fixture, not production code.
import type { UserModelFacts } from '@lobechat/mecha';

/** What a user's own model row says about the model, for the engine. */
export const toUserModelFacts = (row): UserModelFacts => ({
  abilities: row.abilities ?? undefined,
  contextWindowTokens: row.contextWindowTokens,
  deploymentName: row.config?.deploymentName ?? null,
  displayName: row.displayName ?? undefined,
  extendParams: row.settings?.extendParams ?? undefined,
});
