import { chainPolishDictation } from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';

import { chatService } from '@/services/chat';
import { useUserStore } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

import { isPunctuationOnlyEdit, shouldPolishDictation } from './polish';

/**
 * Repunctuate a finished dictation with the user's Flash-tier model. Resolves
 * to undefined whenever the text should stay as dictated: nothing to fix, the
 * request failed, or the model touched the words.
 */
export const polishDictation = async (
  text: string,
  abortController: AbortController,
): Promise<string | undefined> => {
  if (!shouldPolishDictation(text)) return;

  // Translation follows the Flash tier; strip config-only fields such as `enabled`.
  const { model, provider } = systemAgentSelectors.translation(useUserStore.getState());
  let streamed = '';
  let finished: string | undefined;
  await chatService.fetchPresetTaskResult({
    abortController,
    onFinish: async (result) => {
      finished = result;
    },
    onMessageHandle: (chunk) => {
      if (chunk.type === 'text') streamed += chunk.text;
    },
    params: { ...chainPolishDictation(text), model, provider },
    trigger: RequestTrigger.Asr,
  });
  if (abortController.signal.aborted) return;

  const polished = (finished || streamed).trim();
  if (!isPunctuationOnlyEdit(text, polished) || polished === text) return;
  return polished;
};
