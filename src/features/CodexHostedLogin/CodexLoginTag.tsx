'use client';

import { Button, Tag, Tooltip } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { openCodexSignInModal } from './CodexSignInModal';
import type { CodexLoginControl } from './useCodexLoginControl';

/** Marks the account LobeHub keeps the Codex login of; an expired login can be renewed right there. */
const CodexLoginTag = ({ login }: { login: Pick<CodexLoginControl, 'account'> }) => {
  const { t } = useTranslation('chat');

  if (login.account?.expired)
    return (
      <>
        <Tag color={'warning'} size={'small'} style={{ flex: 'none' }}>
          {t('codexLogin.tag.expired')}
        </Tag>
        <Button
          size={'small'}
          style={{ flex: 'none' }}
          variant={'secondary'}
          onClick={(e) => {
            // The row around it opens the account's panel.
            e.stopPropagation();
            openCodexSignInModal();
          }}
        >
          {t('codexLogin.signInAgain')}
        </Button>
      </>
    );

  return (
    <Tooltip title={t('codexLogin.tag.desc')}>
      <Tag size={'small'} style={{ flex: 'none' }}>
        {t('codexLogin.setting.title')}
      </Tag>
    </Tooltip>
  );
};

export default CodexLoginTag;
