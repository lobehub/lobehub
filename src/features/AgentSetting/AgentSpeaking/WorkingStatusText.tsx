'use client';

import { WORKING_STATUS_TEXT_MAX_LENGTH } from '@lobechat/types';
import { Flexbox, Input } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useStore } from '../store';
import { useChatConfigDraft } from './useChatConfigDraft';
import WorkingStatusPreview from './WorkingStatusPreview';

/**
 * The agent's own word for working, shown in place of "Working" while it replies (a Channel's
 * typing line, its member row). Saved on blur or Enter; an empty value goes back to the default.
 */
const WorkingStatusText = memo(() => {
  const { t } = useTranslation('setting');
  const agentId = useStore((s) => s.id);
  const { commit, disabled, draft, setDraft } = useChatConfigDraft('workingStatusText');

  return (
    <Flexbox gap={8}>
      <Input
        allowClear
        disabled={disabled}
        maxLength={WORKING_STATUS_TEXT_MAX_LENGTH}
        placeholder={t('settingOpening.workingStatusText.placeholder')}
        value={draft}
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value)}
        onPressEnter={commit}
      />
      {agentId && <WorkingStatusPreview agentId={agentId} text={draft} />}
    </Flexbox>
  );
});

export default WorkingStatusText;
