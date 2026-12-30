'use client';

import { Button, Flexbox, ModalFooter, useModalContext } from '@lobehub/ui';
import { type FormInstance } from '@lobehub/ui/form';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';

import { useSaveModelConfig } from './useSaveModelConfig';

interface ModelConfigFooterProps {
  formRef: { current?: FormInstance };
  id: string;
  preferencesOnly?: boolean;
  showDeployName?: boolean;
}

const ModelConfigFooter = memo<ModelConfigFooterProps>(
  ({ formRef, id, preferencesOnly, showDeployName }) => {
    const { t } = useTranslation(['common', 'error']);
    const { close } = useModalContext();
    const [loading, setLoading] = useState(false);
    /** Save failure, shown above the footer buttons: the modal stays open with the edited form. */
    const [error, setError] = useState<InlineErrorState | null>(null);
    const save = useSaveModelConfig(id, { preferencesOnly, showDeployName });

    return (
      <Flexbox gap={8}>
        {error && (
          <InlineErrorText
            detail={error.detail}
            style={{ paddingBlockStart: 8, paddingInline: 16 }}
          >
            {error.summary}
          </InlineErrorText>
        )}
        <ModalFooter>
          <Button onClick={close}>{t('cancel', { ns: 'common' })}</Button>
          <Button
            loading={loading}
            variant="primary"
            onClick={async () => {
              const form = formRef.current;
              if (!form) return;

              setError(null);
              setLoading(true);
              try {
                await save(form.getValues());
                close();
              } catch (err) {
                console.error(err);
                setError(toInlineError(t('saveState.saveFailed', { ns: 'error' }), err));
              } finally {
                setLoading(false);
              }
            }}
          >
            {t('ok', { ns: 'common' })}
          </Button>
        </ModalFooter>
      </Flexbox>
    );
  },
);

export default ModelConfigFooter;
