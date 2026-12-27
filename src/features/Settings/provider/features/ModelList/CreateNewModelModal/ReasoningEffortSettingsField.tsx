import { Checkbox, ChipSelect, Flexbox, Select, Text } from '@lobehub/ui';
import { Form } from '@lobehub/ui/form';
import {
  type AiModelReasoningEffortSettings,
  normalizeReasoningEffortSettings,
  REASONING_EFFORT_LEVELS,
  type ReasoningEffortLevel,
} from 'model-bank/aiModel';
import { memo, useId } from 'react';
import { useTranslation } from 'react-i18next';

import {
  setReasoningEffortControlsThinking,
  setReasoningEffortDefault,
  updateReasoningEffortLevels,
} from './utils';

const LevelLabel = ({ level }: { level: ReasoningEffortLevel }) => {
  const { t } = useTranslation('chat');
  const label = t(`reasoningEffort.levels.${level}`);

  // The API value is left out when it only repeats the label.
  if (label.toLowerCase() === level) return label;

  return (
    <Flexbox horizontal align={'baseline'} as={'span'} gap={4}>
      {label}
      <Text as={'span'} fontSize={12} type={'secondary'}>
        {level}
      </Text>
    </Flexbox>
  );
};

const LEVEL_OPTIONS = REASONING_EFFORT_LEVELS.map((level) => ({
  label: <LevelLabel level={level} />,
  value: level,
}));

interface ReasoningEffortSettingsFieldProps {
  disabled?: boolean;
  onChange?: (value: AiModelReasoningEffortSettings | undefined) => void;
  value?: AiModelReasoningEffortSettings;
}

/**
 * Declares a custom model's reasoning effort control: the levels its API
 * accepts and, optionally, the one sent when the user has not picked any.
 * Clearing every level or the default lets it resolve from the same model
 * under other providers; without one there is no control, and a control
 * without a default takes the middle level.
 *
 * Renders its own form rows, so mount it in a `bare` field.
 */
const ReasoningEffortSettingsField = memo<ReasoningEffortSettingsFieldProps>(
  ({ disabled, onChange, value: savedValue }) => {
    const { t } = useTranslation('modelProvider');
    const id = useId();
    const value = normalizeReasoningEffortSettings(savedValue);

    return (
      <>
        <Form.Field
          extra={t('providerModels.item.modelConfig.reasoningEffort.extra')}
          label={t('providerModels.item.modelConfig.reasoningEffort.title')}
        >
          <ChipSelect
            disabled={disabled}
            options={LEVEL_OPTIONS}
            showCount={false}
            value={value?.levels ?? []}
            onChange={(levels) =>
              onChange?.(updateReasoningEffortLevels(value, levels as ReasoningEffortLevel[]))
            }
          />
        </Form.Field>
        {value && (
          <>
            <Form.Field
              desc={t('providerModels.item.modelConfig.reasoningEffort.default.extra')}
              label={t('providerModels.item.modelConfig.reasoningEffort.default.title')}
              layout={'horizontal'}
              minWidth={160}
            >
              <Select
                allowClear
                disabled={disabled}
                id={`${id}-default`}
                options={LEVEL_OPTIONS.filter((option) => value.levels.includes(option.value))}
                value={value.default}
                placeholder={t(
                  'providerModels.item.modelConfig.reasoningEffort.default.placeholder',
                )}
                onChange={(level?: ReasoningEffortLevel) =>
                  onChange?.(setReasoningEffortDefault(value, level))
                }
              />
            </Form.Field>
            <Form.Field
              desc={t('providerModels.item.modelConfig.reasoningEffort.controlsThinking.extra')}
              label={t('providerModels.item.modelConfig.reasoningEffort.controlsThinking.title')}
              layout={'horizontal'}
            >
              <Checkbox
                checked={!!value.controlsThinking}
                disabled={disabled}
                id={`${id}-controls-thinking`}
                onChange={(checked) =>
                  onChange?.(setReasoningEffortControlsThinking(value, checked))
                }
              />
            </Form.Field>
          </>
        )}
      </>
    );
  },
);

export default ReasoningEffortSettingsField;
