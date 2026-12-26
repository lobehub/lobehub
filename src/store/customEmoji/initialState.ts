import { createReplicaState, type ReplicaState } from '@/libs/replica';
import type { CustomEmoji } from '@/services/customEmoji';

export interface CustomEmojiState {
  /** Emojis by id, as messages use them; `null` for an id with no emoji. */
  emojiMap: Record<string, CustomEmoji | null>;
  emojiReplica: ReplicaState<CustomEmoji | null>;
}

export const initialState: CustomEmojiState = {
  emojiMap: {},
  emojiReplica: createReplicaState(),
};
