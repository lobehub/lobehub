import type { AgentPromptInput, BuildAgentInputOptions } from '../../spawn/input';
import { normalizeImage } from '../../spawn/input';

export interface TraeAcpTextPromptBlock {
  text: string;
  type: 'text';
}

export interface TraeAcpImagePromptBlock {
  data: string;
  mimeType: string;
  type: 'image';
}

export type TraeAcpPromptBlock = TraeAcpImagePromptBlock | TraeAcpTextPromptBlock;

/**
 * Convert a LobeHub prompt into standard ACP text/image content blocks.
 * Shared by every ACP harness that takes plain ACP prompts (TRAE, Devin, Copilot, Antigravity);
 * the `TraeAcp*` names are kept because `./spawn` already exports them.
 */
export const buildTraeAcpPrompt = async (
  prompt: AgentPromptInput,
  options: BuildAgentInputOptions = {},
): Promise<TraeAcpPromptBlock[]> => {
  const blocks = typeof prompt === 'string' ? [{ text: prompt, type: 'text' as const }] : prompt;
  const result: TraeAcpPromptBlock[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      result.push({ text: block.text, type: 'text' });
    } else {
      const image = await normalizeImage(block.source, options);
      result.push({
        data: image.buffer.toString('base64'),
        mimeType: image.mediaType,
        type: 'image',
      });
    }
  }
  return result;
};
