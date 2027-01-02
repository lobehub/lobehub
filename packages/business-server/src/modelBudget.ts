import type { OpenAIChatMessage } from '@lobechat/types';

export interface ModelCallBudgetParams {
  /**
   * What the call would send, to price it. Omit it to ask only whether anything is left to spend,
   * before the content is known.
   */
  messages?: OpenAIChatMessage[];
  model: string;
  provider: string;
  userId: string;
  workspaceId?: string;
}

/**
 * Whether the user, or the workspace they act in, can still pay for a background model call, asked
 * before the call so that nobody without budget triggers one.
 *
 * Read only: it reserves nothing, so the call itself may still be refused. Always true here: the
 * calls run on the user's own provider account.
 */
export const hasBudgetForModelCall = async (_params: ModelCallBudgetParams): Promise<boolean> =>
  true;
