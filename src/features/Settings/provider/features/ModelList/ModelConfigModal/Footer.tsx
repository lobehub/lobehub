'use client';

import { Button, Flexbox, ModalFooter, useModalContext } from '@lobehub/ui';
import { type FormInstance } from '@lobehub/ui/form';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { useAiInfraStore } from '@/store/aiInfra';

import { pickModelConfigFormValues, pickPreserveThinkingChange } from './utils';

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
    const [editingProvider, updateAiModelsConfig, updateModelReasoningConfig] = useAiInfraStore(
      (s) => [s.activeAiProvider!, s.updateAiModelsConfig, s.updateModelReasoningConfig],
    );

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
              if (!editingProvider || !id || !form) return;
              const builtinCard = useAiInfraStore
                .getState()
                .builtinAiModelList.find(
                  (item) => item.id === id && item.providerId === editingProvider,
                );
              const values = form.getValues();
              const preserveThinking = pickPreserveThinkingChange(values);
              const data = pickModelConfigFormValues(values, {
                cardReasoningEffort: builtinCard?.settings?.reasoningEffort,
                showDeployName,
              });

              setError(null);
              setLoading(true);
              try {
                if (!preferencesOnly) await updateAiModelsConfig(id, editingProvider, data);
                // Personal, unlike the model row, which a workspace shares.
                if (preserveThinking !== undefined)
                  await updateModelReasoningConfig(
                    id,
                    editingProvider,
                    { preserveThinking },
                    { silent: true },
                  );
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
