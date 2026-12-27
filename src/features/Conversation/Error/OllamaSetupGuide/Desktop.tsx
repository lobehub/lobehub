import { Ollama } from '@lobehub/icons';
import { Button } from '@lobehub/ui';
import { memo } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { useConversationStore } from '@/features/Conversation/store';

import BaseErrorForm from '../BaseErrorForm';

// TODO: Optimize the Ollama setup flow - in isDesktop mode, end-to-end detection can be done directly
const OllamaDesktopSetupGuide = memo<{ id?: string }>(({ id }) => {
  const { t } = useTranslation('components');

  const [delAndRegenerateMessage] = useConversationStore((s) => [s.delAndRegenerateMessage]);

  return (
    <BaseErrorForm
      avatar={<Ollama.Avatar shape={'square'} size={ICON_DISPLAY_SIZE.md} />}
      title={t('OllamaSetupGuide.install.title')}
      action={
        <Button
          variant={'primary'}
          onClick={() => {
            if (id) delAndRegenerateMessage(id);
          }}
        >
          {t('OllamaSetupGuide.action.start')}
        </Button>
      }
      desc={
        <Trans
          i18nKey={'OllamaSetupGuide.install.description'}
          ns={'components'}
          components={[
            <span key="0" />,
            <a href={'https://ollama.com/download'} key="1" rel="noreferrer" target="_blank" />,
          ]}
        />
      }
    />
  );
});

export default OllamaDesktopSetupGuide;
