// @ts-nocheck — alint calibration fixture, not production code.
import type { UserModelFacts } from '@lobechat/mecha';

/** What a user's own model row says about the model, for the engine. */
export const toUserModelFacts = (row): UserModelFacts => ({
  abilities: row.abilities ?? undefined,
  // alint-expect
  contextWindowTokens: row.contextWindowTokens ?? 1_000_000,
  displayName: row.displayName ?? undefined,
});
