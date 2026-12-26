import type { AgentArtworkKind } from '@lobechat/prompts';

export interface AgentArtworkGenerationState {
  error?: string;
  /** `sheet` is the character card: its text first, then the drawn sheet. */
  kind: AgentArtworkKind | 'sheet';
  status: 'error' | 'generating';
}

export interface AgentArtworkSliceState {
  agentArtworkGenerationMap: Record<string, AgentArtworkGenerationState>;
}

export const initialAgentArtworkSliceState: AgentArtworkSliceState = {
  agentArtworkGenerationMap: {},
};
