import { oppositeFollowUpBehavior } from '@lobechat/types';

import { useUserStore } from '@/store/user';
import { preferenceSelectors, userGeneralSettingsSelectors } from '@/store/user/selectors';

import { useChatInputStore } from '../store';
import { useCommandKeyHeld } from './useCommandKeyHeld';

/**
 * How the message in the composer goes out if it is sent right now, for the
 * Send button beside Stop. Holding Cmd/Ctrl flips it where Cmd/Ctrl+Enter is
 * the alternate send key.
 *
 * Returns:
 * - `alternate`: send with the opposite of the Follow-up behavior setting. Pass
 *   it to `handleSendButton`, so a click sends what the button shows.
 * - `queues`: the message waits for the run to end instead of joining it.
 */
export const useFollowUpSend = (): { alternate: boolean; queues: boolean } => {
  const setting = useUserStore(userGeneralSettingsSelectors.followUpBehavior);
  const useCmdEnterToSend = useUserStore(preferenceSelectors.useCmdEnterToSend);
  const isFollowUp = useChatInputStore(
    (s) => !!s.sendButtonProps?.generating && !!s.sendButtonProps.showSendWhileGenerating,
  );
  const waitsForRunEnd = useChatInputStore((s) => !!s.sendButtonProps?.followUpWaitsForRunEnd);
  // Expanded, Cmd/Ctrl+Enter is the plain send key: nothing to send the other way.
  const offersAlternate = useChatInputStore((s) => !!s.resolveAlternateSend && !s.expand);
  const held = useCommandKeyHeld();

  if (!isFollowUp) return { alternate: false, queues: false };

  // When the message waits either way (e.g. unsteerable run or queued message ahead),
  // holding Cmd/Ctrl cannot flip the outcome, so don't swap the click behavior either.
  const canSwap = offersAlternate && !useCmdEnterToSend && !waitsForRunEnd;
  const alternate = held && canSwap;
  const mode = alternate ? oppositeFollowUpBehavior(setting) : setting;
  return { alternate, queues: mode === 'queue' || waitsForRunEnd };
};
