'use client';

import { SPEAKING_STYLE_MAX_LENGTH } from '@lobechat/types';
import { Flexbox, TextArea } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useStore } from '../store';
import SpeakingLines from './SpeakingLines';
import { useChatConfigDraft } from './useChatConfigDraft';

/** How the agent talks: how it types, its wording, lines it says often. Saved on blur. */
const SpeakingStyle = memo(() => {
  const { t } = useTranslation('setting');
  const agentId = useStore((s) => s.id);
  const { commit, disabled, draft, save, setDraft } = useChatConfigDraft('speakingStyle');

  return (
    <Flexbox gap={12}>
      <TextArea
        aria-label={t('settingAgent.speakingStyle.tone')}
        autoSize={{ maxRows: 16, minRows: 4 }}
        disabled={disabled}
        maxLength={SPEAKING_STYLE_MAX_LENGTH}
        placeholder={t('settingAgent.speakingStyle.placeholder')}
        value={draft}
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
      />
      {agentId && !disabled && (
        <SpeakingLines
          agentId={agentId}
          key={agentId}
          style={draft}
          onApply={(style) => void save(style)}
        />
      )}
    </Flexbox>
  );
});

export default SpeakingStyle;
