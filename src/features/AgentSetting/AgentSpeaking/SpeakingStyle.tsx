'use client';

import { SPEAKING_STYLE_MAX_LENGTH } from '@lobechat/types';
import { TextArea } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatConfigDraft } from './useChatConfigDraft';

/** How the agent talks: tone, wording, catchphrases. Saved on blur. */
const SpeakingStyle = memo(() => {
  const { t } = useTranslation('setting');
  const { commit, disabled, draft, setDraft } = useChatConfigDraft('speakingStyle');

  return (
    <TextArea
      aria-label={t('settingAgent.speakingStyle.tone')}
      autoSize={{ maxRows: 12, minRows: 4 }}
      disabled={disabled}
      maxLength={SPEAKING_STYLE_MAX_LENGTH}
      placeholder={t('settingAgent.speakingStyle.placeholder')}
      value={draft}
      onBlur={commit}
      onChange={(event) => setDraft(event.target.value)}
    />
  );
});

export default SpeakingStyle;
