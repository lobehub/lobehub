import type { AgentArtworkKind } from '@lobechat/prompts';

export interface AgentArtworkGenerationState {
  error?: string;
  /** `sheet` is the character card: its text first, then the drawn sheet. */
  kind: AgentArtworkKind | 'sheet';
  status: 'error' | 'generating';
  /** The texts of a `sheet` are being written; the drawing has not started. */
  writing?: boolean;
}

export interface AgentArtworkSliceState {
  agentArtworkGenerationMap: Record<string, AgentArtworkGenerationState>;
}

export const initialAgentArtworkSliceState: AgentArtworkSliceState = {
  agentArtworkGenerationMap: {},
};
