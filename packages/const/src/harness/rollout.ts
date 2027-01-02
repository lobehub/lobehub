import type { TopicHarnessChange } from '@lobechat/types';

import { agentHarnessMode, type AgentHarnessSetting, type TopicHarnessFacts } from './choice';

/** Which share brings a topic to the new engine: that of topics being created, or of rounds in those that exist. */
export type RolloutShare = 'existing-topics' | 'new-topics';

/**
 * How likely a topic nobody chose an engine for gets the new one, 0 to 100 each: as it is created,
 * and with each later round.
 */
export type HarnessRollout = Record<RolloutShare, number>;

export const NO_ROLLOUT: HarnessRollout = { 'existing-topics': 0, 'new-topics': 0 };

/** The configured shares: `{ newTopicsPercent, existingTopicsPercent }`. Anything unclear is 0. */
export const parseHarnessRollout = (value: unknown): HarnessRollout => {
  const stored = (value ?? {}) as Record<string, unknown>;
  const percent = (field: string) => {
    const share = stored[field];
    return typeof share === 'number' && share >= 0 && share <= 100 ? share : 0;
  };
  return {
    'existing-topics': percent('existingTopicsPercent'),
    'new-topics': percent('newTopicsPercent'),
  };
};

/**
 * What a topic draws, from 0 up to 100: a share above it brings the topic to the new engine. It is
 * a hash of what names the draw, so a repeated request draws the same again: FNV-1a, spread evenly by
 * the finaliser of murmur3.
 *
 * A new topic draws once, as it is created. One that stayed on the previous engine draws again as
 * each later round begins, so any share above 0 brings every topic that goes on, sooner or later.
 */
export const rolloutDraw = (name: string) => {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < name.length; index++) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85_eb_ca_6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2_b2_ae_35);
  hash ^= hash >>> 16;
  return ((hash >>> 0) / 0x1_00_00_00_00) * 100;
};

/** What names the draw of a round in a topic that exists. `round` stays the same when it is repeated. */
export const roundDrawName = (topicId: string, round: string) => `${topicId}:${round}`;

/**
 * Whether nobody ever chose an engine for a topic, neither in it nor for its agent. Only such topics
 * take part in the rollout, until a share brings them to the new engine.
 */
export const isUndecidedTopic = (
  agent: AgentHarnessSetting | null | undefined,
  { groupId, metadata }: Pick<TopicHarnessFacts, 'groupId' | 'metadata'>,
) =>
  !groupId &&
  !agentHarnessMode(agent) &&
  !metadata?.harnessUpgrade &&
  metadata?.harness !== 'go-v1';

/** What a topic records once a share brought it to the new engine. It stays, whatever becomes of the share. */
export const rolloutChange = (share: RolloutShare, at = new Date()): TopicHarnessChange => ({
  at: at.toISOString(),
  by: share,
  source: 'rollout',
  to: 'go-v1',
});
