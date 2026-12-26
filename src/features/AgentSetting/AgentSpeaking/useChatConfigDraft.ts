import { useEffect, useState } from 'react';

import { useStore } from '../store';
import { selectors } from '../store/selectors';

/**
 * A chat config text edited in place: typed into a draft, saved trimmed once the field is left. An
 * empty value is saved too, which goes back to the default.
 */
export const useChatConfigDraft = (key: 'speakingStyle' | 'workingStatusText') => {
  const saved = useStore((s) => selectors.chatConfig(s)[key]) ?? '';
  const [disabled, setChatConfig] = useStore((s) => [s.disabled, s.setChatConfig]);
  const [draft, setDraft] = useState(saved);

  useEffect(() => setDraft(saved), [saved]);

  const commit = () => {
    const next = draft.trim();
    setDraft(next);
    if (disabled || next === saved) return;
    void setChatConfig({ [key]: next });
  };

  return { commit, disabled, draft, setDraft };
};
