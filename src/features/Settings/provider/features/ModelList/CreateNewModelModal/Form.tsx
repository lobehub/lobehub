import {
  isDropMismatchedThinkingConfigurable,
  isPreserveThinkingConfigurable,
} from '@lobechat/mecha/preserveThinking';
import { Checkbox, Input, Select } from '@lobehub/ui';
import { Form, type FormInstance, type FormValues, useForm, useWatch } from '@lobehub/ui/form';
import type { AiModelType, AiProviderModelListItem, ExtendParamsType } from 'model-bank';
import { memo, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import MaxTokenSlider from '@/components/MaxTokenSlider';
import { aiModelSelectors, aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';
import { type ChatModelCard } from '@/types/llm';

import DropMismatchedThinkingField from './DropMismatchedThinkingField';
import ExtendParamsSelect from './ExtendParamsSelect';
import PreserveThinkingField from './PreserveThinkingField';
import ReasoningEffortSettingsField from './ReasoningEffortSettingsField';
import TTSVoiceSelect from './TTSVoiceSelect';
import { canConfigureContextCachingTTL, CUSTOM_MODEL_TYPES, hasDuplicateModelId } from './utils';

interface ModelConfigFormProps {
  disabled?: boolean;
  existingModelIds?: string[];
  idEditable?: boolean;
  initialValues?: ChatModelCard & Pick<AiProviderModelListItem, 'parameters' | 'voices'>;
  onFormInstanceReady: (instance: FormInstance) => void;
  /** Only the user's own settings for the model, for one whose definition they cannot edit. */
  preferencesOnly?: boolean;
  /** The provider of the existing model being configured; absent while creating one. */
  provider?: string;
  showDeployName?: boolean;
  type?: AiModelType;
}

const ModelConfigForm = memo<ModelConfigFormProps>(
  ({
    showDeployName,
    idEditable = true,
    onFormInstanceReady,
    initialValues,
    disabled,
    existingModelIds = [],
    preferencesOnly,
    provider,
    type,
  }) => {
    const { t } = useTranslation('modelProvider');

    const baseURL = useAiInfraStore(
      (s) => aiProviderSelectors.activeProviderConfig(s)?.keyVaults?.baseURL,
    );
    const formInstance = useForm<FormValues>({ initialValues });
    // Follow the type picked in the form, so choosing `tts` while creating or editing a
    // model shows the voice field right away.
    const currentType = (useWatch(formInstance, 'type') as AiModelType | undefined) ?? type;

    // The id is typed in the form while creating a model.
    const currentModelId = useWatch(formInstance, 'id') as string | undefined;

    // Follows the form, so ticking deep thinking shows the choice right away.
    const reasoning = useWatch(formInstance, 'abilities.reasoning') as boolean | undefined;
    const extendParams = useWatch(formInstance, 'settings.extendParams') as
      ExtendParamsType[] | undefined;

    const modelTypeOptions = useMemo(
      () =>
        CUSTOM_MODEL_TYPES.map((value) => {
          const label = t(`providerModels.item.modelConfig.type.options.${value}`);

          return {
            label: label !== value ? `${label} (${value})` : label,
            value,
          };
        }),
      [t],
    );

    useEffect(() => {
      onFormInstanceReady(formInstance);
    }, []);

    const modelId = initialValues?.id;
    const savedPreserveThinking = useAiInfraStore(
      aiModelSelectors.isModelPreserveThinkingEnabled(modelId ?? '', provider ?? ''),
    );
    const preservesThinking =
      (useWatch(formInstance, 'preserveThinking') as boolean | undefined) ?? savedPreserveThinking;
    const thinkingFacts = modelId &&
      provider &&
      currentType === 'chat' && { extendParams, model: modelId, provider, reasoning };
    const preserveThinkingField = thinkingFacts &&
      isPreserveThinkingConfigurable(thinkingFacts) && (
        <Form.Field
          desc={t('providerModels.item.modelConfig.preserveThinking.extra')}
          label={t('providerModels.item.modelConfig.preserveThinking.title')}
          layout={'horizontal'}
          name={'preserveThinking'}
        >
          <PreserveThinkingField modelId={thinkingFacts.model} provider={thinkingFacts.provider} />
        </Form.Field>
      );
    // It only acts on replayed thinking, so it has nothing to offer while replay is off.
    const dropMismatchedThinkingField = thinkingFacts &&
      preservesThinking &&
      isDropMismatchedThinkingConfigurable(thinkingFacts) && (
        <Form.Field
          desc={t('providerModels.item.modelConfig.dropMismatchedThinking.extra')}
          label={t('providerModels.item.modelConfig.dropMismatchedThinking.title')}
          layout={'horizontal'}
          name={'dropMismatchedThinking'}
        >
          <DropMismatchedThinkingField
            modelId={thinkingFacts.model}
            provider={thinkingFacts.provider}
          />
        </Form.Field>
      );

    if (preferencesOnly)
      return (
        <Form form={formInstance} layout={'vertical'} style={{ marginTop: 16 }}>
          {preserveThinkingField}
          {dropMismatchedThinkingField}
        </Form>
      );

    return (
      <div
        onClick={(e) => {
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
        }}
      >
        <Form form={formInstance} layout={'vertical'} style={{ marginTop: 16 }}>
          <Form.Field
            required
            extra={t('providerModels.item.modelConfig.id.extra')}
            label={t('providerModels.item.modelConfig.id.title')}
            name={'id'}
            validate={(value?: string) =>
              hasDuplicateModelId(value, existingModelIds)
                ? t('providerModels.item.modelConfig.id.duplicate')
                : undefined
            }
          >
            <Input
              disabled={disabled || !idEditable}
              placeholder={t('providerModels.item.modelConfig.id.placeholder')}
            />
          </Form.Field>
          {showDeployName && (
            <Form.Field
              extra={t('providerModels.item.modelConfig.deployName.extra')}
              label={t('providerModels.item.modelConfig.deployName.title')}
              name={'config.deploymentName'}
            >
              <Input
                disabled={disabled}
                placeholder={t('providerModels.item.modelConfig.deployName.placeholder')}
              />
            </Form.Field>
          )}
          <Form.Field
            label={t('providerModels.item.modelConfig.displayName.title')}
            name={'displayName'}
          >
            <Input
              disabled={disabled}
              placeholder={t('providerModels.item.modelConfig.displayName.placeholder')}
            />
          </Form.Field>
          {currentType === 'tts' && (
            <Form.Field
              extra={t('providerModels.item.modelConfig.ttsVoice.extra')}
              label={t('providerModels.item.modelConfig.ttsVoice.title')}
              name={'settings.ttsVoice'}
            >
              <TTSVoiceSelect
                disabled={disabled}
                voices={initialValues?.voices}
                defaultVoice={
                  (initialValues?.parameters as { voice?: { default?: string } } | undefined)?.voice
                    ?.default
                }
              />
            </Form.Field>
          )}
          <Form.Field
            extra={t('providerModels.item.modelConfig.tokens.extra')}
            label={t('providerModels.item.modelConfig.tokens.title')}
            name={'contextWindowTokens'}
          >
            <MaxTokenSlider />
          </Form.Field>
          <Form.Field
            extra={t('providerModels.item.modelConfig.extendParams.extra')}
            label={t('providerModels.item.modelConfig.extendParams.title')}
            name={'settings.extendParams'}
          >
            <ExtendParamsSelect model={currentModelId} />
          </Form.Field>
          {canConfigureContextCachingTTL(provider, currentModelId, currentType, baseURL) && (
            <Form.Field
              emptyValue={'auto'}
              extra={t('providerModels.item.modelConfig.contextCachingTTL.extra')}
              label={t('providerModels.item.modelConfig.contextCachingTTL.title')}
              name={'settings.contextCachingTTL'}
            >
              <Select
                disabled={disabled}
                options={[
                  {
                    label: t('providerModels.item.modelConfig.contextCachingTTL.auto'),
                    value: 'auto',
                  },
                  {
                    label: t('providerModels.item.modelConfig.contextCachingTTL.fiveMinutes'),
                    value: '5m',
                  },
                  {
                    label: t('providerModels.item.modelConfig.contextCachingTTL.oneHour'),
                    value: '1h',
                  },
                ]}
              />
            </Form.Field>
          )}
          <Form.Field bare name={'settings.reasoningEffort'}>
            <ReasoningEffortSettingsField disabled={disabled} />
          </Form.Field>
          {preserveThinkingField}
          {dropMismatchedThinkingField}
          <Form.Field
            desc={t('providerModels.item.modelConfig.functionCall.extra')}
            label={t('providerModels.item.modelConfig.functionCall.title')}
            layout={'horizontal'}
            name={'abilities.functionCall'}
          >
            <Checkbox disabled={disabled} />
          </Form.Field>
          <Form.Field
            desc={t('providerModels.item.modelConfig.vision.extra')}
            label={t('providerModels.item.modelConfig.vision.title')}
            layout={'horizontal'}
            name={'abilities.vision'}
          >
            <Checkbox disabled={disabled} />
          </Form.Field>
          <Form.Field
            desc={t('providerModels.item.modelConfig.reasoning.extra')}
            label={t('providerModels.item.modelConfig.reasoning.title')}
            layout={'horizontal'}
            name={'abilities.reasoning'}
          >
            <Checkbox disabled={disabled} />
          </Form.Field>
          <Form.Field
            desc={t('providerModels.item.modelConfig.search.extra')}
            label={t('providerModels.item.modelConfig.search.title')}
            layout={'horizontal'}
            name={'abilities.search'}
          >
            <Checkbox disabled={disabled} />
          </Form.Field>

          <Form.Field
            desc={t('providerModels.item.modelConfig.imageOutput.extra')}
            label={t('providerModels.item.modelConfig.imageOutput.title')}
            layout={'horizontal'}
            name={'abilities.imageOutput'}
          >
            <Checkbox disabled={disabled} />
          </Form.Field>
          <Form.Field
            desc={t('providerModels.item.modelConfig.video.extra')}
            label={t('providerModels.item.modelConfig.video.title')}
            layout={'horizontal'}
            name={'abilities.video'}
          >
            <Checkbox disabled={disabled} />
          </Form.Field>
          <Form.Field
            extra={t('providerModels.item.modelConfig.type.extra')}
            label={t('providerModels.item.modelConfig.type.title')}
            name={'type'}
          >
            <Select
              disabled={disabled}
              options={modelTypeOptions}
              placeholder={t('providerModels.item.modelConfig.type.placeholder')}
            />
          </Form.Field>
          {/*<Form.Item*/}
          {/*  extra={t('providerModels.item.modelConfig.files.extra')}*/}
          {/*  label={t('providerModels.item.modelConfig.files.title')}*/}
          {/*  name={['abilities', 'files']}*/}
          {/*  valuePropName={'checked'}*/}
          {/*>*/}
          {/*  <Checkbox />*/}
          {/*</Form.Item>*/}
        </Form>
      </div>
    );
  },
);
export default ModelConfigForm;
