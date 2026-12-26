'use client';

import { WORKING_STATUS_TEXT_MAX_LENGTH } from '@lobechat/types';
import { Input } from '@lobehub/ui';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useStore } from '../store';
import { selectors } from '../store/selectors';

/**
 * The agent's own word for working, shown in place of "Working" while it replies (a Channel's
 * typing line, its member row). Saved on blur or Enter; an empty value goes back to the default.
 */
const WorkingStatusText = memo(() => {
  const { t } = useTranslation('setting');
  const saved = useStore((s) => selectors.chatConfig(s).workingStatusText) ?? '';
  const [disabled, setChatConfig] = useStore((s) => [s.disabled, s.setChatConfig]);
  const [draft, setDraft] = useState(saved);

  useEffect(() => setDraft(saved), [saved]);

  const commit = () => {
    const next = draft.trim();
    setDraft(next);
    if (disabled || next === saved) return;
    void setChatConfig({ workingStatusText: next });
  };

  return (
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
  );
});

export default WorkingStatusText;
