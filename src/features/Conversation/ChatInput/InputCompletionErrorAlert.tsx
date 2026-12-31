'use client';

import { Button, Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useBusinessInputCompletionErrorAlert } from '@/business/client/hooks/useBusinessInputCompletionErrorAlert';
import { NoticeAlert } from '@/components/NoticeAlert';
import { getInputCompletionPauseReason } from '@/features/ChatInput/InputEditor/inputCompletionError';
import { selectors, useChatInputStore } from '@/features/ChatInput/store';
import type { InputCompletionError } from '@/features/ChatInput/store/initialState';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';

export const InputCompletionErrorAlertContent = memo<{
  inputCompletionError: InputCompletionError;
}>(({ inputCompletionError }) => {
  const { t } = useTranslation('chat');
  const clearInputCompletionError = useChatInputStore((state) => state.clearInputCompletionError);
  const dismissInputCompletionError = useChatInputStore(
    (state) => state.dismissInputCompletionError,
  );
  const businessAlert = useBusinessInputCompletionErrorAlert({
    error: inputCompletionError,
    onRetry: clearInputCompletionError,
  });

  const action = businessAlert.action ?? (
    <Flexbox horizontal align={'center'} gap={8}>
      <Button size={'small'} variant={'primary'} onClick={clearInputCompletionError}>
        {t('input.inputCompletionError.retry')}
      </Button>
      <WorkspaceLink to={'/settings/conversation#conversation-inputCompletion'}>
        <Button size={'small'}>{t('input.inputCompletionError.settings')}</Button>
      </WorkspaceLink>
    </Flexbox>
  );

  // The title names what stopped; the description says why and when it resumes,
  // in the business copy's words when there is one. Before, that sentence stood in for the title
  // and never said it was the input suggestions that paused.
  return (
    <>
      <Flexbox paddingBlock={'0 8px'}>
        <NoticeAlert
          closable
          showIcon
          action={action}
          description={
            businessAlert.description ??
            t(
              `input.inputCompletionError.reason.${getInputCompletionPauseReason(inputCompletionError)}`,
            )
          }
          title={t('input.inputCompletionError.title')}
          type={'warning'}
          onClose={dismissInputCompletionError}
        />
      </Flexbox>
      {businessAlert.extra}
    </>
  );
});

InputCompletionErrorAlertContent.displayName = 'InputCompletionErrorAlertContent';

const InputCompletionErrorAlert = memo(() => {
  const inputCompletionError = useChatInputStore(selectors.inputCompletionErrorVisible);

  if (!inputCompletionError) return null;

  return <InputCompletionErrorAlertContent inputCompletionError={inputCompletionError} />;
});

InputCompletionErrorAlert.displayName = 'InputCompletionErrorAlert';

export default InputCompletionErrorAlert;
