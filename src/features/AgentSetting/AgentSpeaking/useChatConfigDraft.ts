import { useEffect, useRef, useState } from 'react';

import { useAgentStore } from '@/store/agent';

import { useStore } from '../store';
import { selectors } from '../store/selectors';

/**
 * A chat config text edited in place: typed into a draft, saved trimmed once the field is left. An
 * empty value is saved too, which goes back to the default.
 *
 * A failed save keeps the text in the field, and leaving the field again sends it again. The agent
 * store reports the failure, and may either keep the unsaved value or take the server's back.
 */
export const useChatConfigDraft = (key: 'speakingStyle' | 'workingStatusText') => {
  const saved = useStore((s) => selectors.chatConfig(s)[key]) ?? '';
  const [agentId, disabled] = useStore((s) => [s.id, s.disabled]);
  const updateChatConfig = useAgentStore((s) => s.updateAgentChatConfigById);
  const [draft, setDraft] = useState(saved);
  // Sent and not confirmed: still on its way, or failed.
  const unconfirmed = useRef<string>(undefined);

  useEffect(() => {
    if (unconfirmed.current === undefined) setDraft(saved);
  }, [saved]);

  const save = async (value: string) => {
    const next = value.trim();
    setDraft(next);
    if (disabled || !agentId) return;
    if (next === saved && unconfirmed.current === undefined) return;

    unconfirmed.current = next;
    try {
      await updateChatConfig(agentId, { [key]: next }, { rethrow: true });
      if (unconfirmed.current === next) unconfirmed.current = undefined;
    } catch {
      // Already reported by the store; the text stays for another try.
    }
  };

  return { commit: () => save(draft), disabled, draft, save, setDraft };
};
