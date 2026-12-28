export interface AgentEmojiPacksProps {
  agentId: string;
  readOnly?: boolean;
}

/**
 * Business slot: the emoji packs an agent made, on its character card page. This build stores no
 * custom emojis, so there is nothing to list.
 */
export const AgentEmojiPacks = (_: AgentEmojiPacksProps) => null;
