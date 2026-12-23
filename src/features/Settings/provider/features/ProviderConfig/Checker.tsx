'use client';

import { type ChatMessageError } from '@lobechat/types';
import { RequestTrigger, TraceNameMap } from '@lobechat/types';
import { isRecord, pickTrimmedString } from '@lobechat/utils/object';
import { Alert, Button, Flexbox, Highlighter, Select, Spin } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleCheckIcon } from 'lucide-react';
import { ModelProvider } from 'model-bank/modelProvider';
import { type ReactNode } from 'react';
import { memo, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import { usePermission } from '@/hooks/usePermission';
import { useProviderName } from '@/hooks/useProviderName';
import { aiProviderService } from '@/services/aiProvider';
import { chatService } from '@/services/chat';
import { aiModelSelectors, aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';
import { getRuntimeErrorMessage } from '@/utils/locale/runtimeErrorMessage';

const styles = stylex.create({ popup: { width: '380px' } });
const Error = memo<{ error: ChatMessageError }>(({ error }) => {
  const { t } = useTranslation(['error', 'modelRuntime']);
  const providerName = useProviderName(error.body?.provider);
  const bodyMessage = isRecord(error.body)
    ? pickTrimmedString(error.body.message)
    : pickTrimmedString(error.body);
  const fallbackMessage =
    pickTrimmedString(error.message) ?? bodyMessage ?? t('response.UnknownChatFetchError');

  return (
    <Flexbox gap={8} style={{ width: '100%' }}>
      <Alert
        showIcon
        title={getRuntimeErrorMessage(t, error.type, { provider: providerName }, fallbackMessage)}
        type={'error'}
        extra={
          <Flexbox paddingBlock={8} paddingInline={16}>
            <Highlighter
              actionIconSize={'small'}
              language={'json'}
              variant={'borderless'}
              wrap={true}
            >
              {JSON.stringify(error.body || error, null, 2)}
            </Highlighter>
          </Flexbox>
        }
      />
    </Flexbox>
  );
});

export type CheckErrorRender = (props: {
  defaultError: ReactNode;
  error?: ChatMessageError;
  setError: (error?: ChatMessageError) => void;
}) => ReactNode;

interface CheckerErrorProps {
  checkErrorRender?: CheckErrorRender;
  error: ChatMessageError;
  setError: (error?: ChatMessageError) => void;
}

/**
 * The failed check's details. ProviderConfig renders it as its own full-width form row: inside
 * the checker row it would be squeezed into the control column.
 */
export const CheckerError = memo<CheckerErrorProps>(
  ({ checkErrorRender: CheckErrorRender, error, setError }) => {
    const defaultError = <Error error={error} />;

    return CheckErrorRender ? (
      <CheckErrorRender defaultError={defaultError} error={error} setError={setError} />
    ) : (
      defaultError
    );
  },
);

interface ConnectionCheckerProps {
  /**
   * `credentials`: verify the key on the server without a check model, for providers that
   * serve no chat models. Defaults to a chat round-trip with `model`.
   */
  checkMode?: 'chat' | 'credentials';
  model?: string;
  onAfterCheck: () => Promise<void>;
  onBeforeCheck: () => Promise<boolean>;
  provider: string;
  /** Reports the check result; the caller renders a failure with {@link CheckerError}. */
  setError: (error?: ChatMessageError) => void;
}

const Checker = memo<ConnectionCheckerProps>(
  ({ checkMode = 'chat', model, provider, setError, onBeforeCheck, onAfterCheck }) => {
    const { t } = useTranslation('setting');
    const { allowed: canManageProvider } = usePermission('manage_provider_key');

    const [isProviderConfigUpdating, updateAiProviderConfig] = useAiInfraStore((s) => [
      aiProviderSelectors.isProviderConfigUpdating(provider)(s),
      s.updateAiProviderConfig,
    ]);
    const aiProviderModelList = useAiInfraStore((s) =>
      aiModelSelectors.getAiProviderModelList(provider)(s),
    );

    // Sort models for better UX:
    // 1. checkModel first (provider's recommended test model)
    // 2. enabled models (user is actively using)
    // 3. by releasedAt descending (newer models first)
    // 4. models without releasedAt last
    const sortedModels = useMemo(() => {
      const chatModels = aiProviderModelList.filter((m) => m.type === 'chat');

      const sorted = [...chatModels].sort((a, b) => {
        // checkModel always first
        if (a.id === model) return -1;
        if (b.id === model) return 1;

        // enabled models come before disabled
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;

        // sort by releasedAt descending, models without releasedAt go last
        if (a.releasedAt && b.releasedAt) {
          return new Date(b.releasedAt).getTime() - new Date(a.releasedAt).getTime();
        }
        if (a.releasedAt && !b.releasedAt) return -1;
        if (!a.releasedAt && b.releasedAt) return 1;

        return 0;
      });

      return sorted.map((m) => m.id);
    }, [aiProviderModelList, model]);

    const [loading, setLoading] = useState(false);
    const [pass, setPass] = useState(false);
    const [checkModel, setCheckModel] = useState(model);
    const needsModelSelection =
      provider === ModelProvider.Modellix && checkMode === 'chat' && !checkModel;

    // Sync checkModel state when model prop changes
    useEffect(() => {
      setCheckModel(model);
    }, [model]);

    const checkCredentials = async () => {
      setLoading(true);
      try {
        const result = await aiProviderService.checkProviderConnectivity(provider);
        if (result.ok) {
          setPass(true);
          return;
        }

        const errorType =
          ('errorType' in result && typeof result.errorType === 'string' && result.errorType) ||
          'ConnectionCheckFailed';
        setError({
          body: { error: result.error, provider },
          message: result.error,
          type: errorType as ChatMessageError['type'],
        });
      } catch (error) {
        setError({
          body: { provider },
          message: (error as Error)?.message,
          type: 'ConnectionCheckFailed',
        });
      } finally {
        setLoading(false);
      }
    };

    const checkConnection = async () => {
      // Clear previous check results immediately
      setPass(false);
      setError(undefined);

      if (checkMode === 'credentials') return checkCredentials();

      let isError = false;

      await chatService.fetchPresetTaskResult({
        onError: (_, rawError) => {
          setError(rawError);
          setPass(false);
          isError = true;
        },

        onFinish: async (value) => {
          // A provider error inside a 200 stream (a relayed device call, or any
          // in-stream error) also finishes the stream: keep that error.
          if (isError) return;

          if (value) {
            setError(undefined);
            setPass(true);
          } else {
            setPass(false);
            setError({
              body: value,
              message: getRuntimeErrorMessage(t, 'ConnectionCheckFailed'),
              type: 'ConnectionCheckFailed',
            });
          }
        },
        onLoadingChange: (loading) => {
          setLoading(loading);
        },
        params: {
          messages: [
            {
              content: 'hello',
              role: 'user',
            },
          ],
          model: checkModel,
          provider,
        },
        trace: {
          sessionId: `connection:${provider}`,
          topicId: checkModel,
          traceName: TraceNameMap.ConnectivityChecker,
        },
        trigger: RequestTrigger.ProviderCheck,
      });
    };

    return (
      <Flexbox horizontal gap={8}>
        {checkMode !== 'credentials' && (
          <Select
            virtual
            disabled={!canManageProvider}
            listItemHeight={36}
            options={sortedModels.map((id) => ({ label: id, value: id }))}
            popupClassName={stylex.props(styles.popup).className}
            suffixIcon={isProviderConfigUpdating && <Spin size="small" />}
            value={checkModel}
            optionRender={({ value }) => {
              return (
                <Flexbox horizontal align={'center'} gap={6}>
                  <ModelIcon model={value as string} size={ICON_SIZE.xl} />
                  {value}
                </Flexbox>
              );
            }}
            style={{
              flex: 1,
              overflow: 'hidden',
            }}
            onSelect={async (value) => {
              if (!canManageProvider) return;

              // Update local state
              setCheckModel(value);
              setPass(false);
              setError(undefined);

              // Persist the selected model to provider config
              // This allows the model to be retained after page refresh
              await updateAiProviderConfig(provider, { checkModel: value });
            }}
          />
        )}
        <Button
          disabled={!canManageProvider || isProviderConfigUpdating || needsModelSelection}
          icon={pass ? CircleCheckIcon : undefined}
          loading={loading}
          style={
            pass
              ? {
                  borderColor: cssVar.colorSuccess,
                  color: cssVar.colorSuccess,
                }
              : undefined
          }
          onClick={async () => {
            if (!canManageProvider || needsModelSelection) return;

            try {
              const shouldCheck = await onBeforeCheck();
              if (!shouldCheck) return;

              await checkConnection();
            } finally {
              await onAfterCheck();
            }
          }}
        >
          {pass ? t('llm.checker.pass') : t('llm.checker.button')}
        </Button>
      </Flexbox>
    );
  },
);

export default Checker;
