'use client';

import {
  Center,
  Flexbox,
  Icon,
  Input,
  Select,
  Text,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { Form, useForm, useWatch } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon } from 'lucide-react';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { ICON_SIZE } from '@/const/iconSize';
import { agentEvalService } from '@/services/agentEval';
import { densityTokens } from '@/styles/density.stylex';

import { getPresetsByCategory } from '../../config/datasetPresets';

const CATEGORY_LABELS: Record<string, string> = {
  'custom': 'Custom',
  'memory': 'Memory',
  'reference': 'Reference Formats',
  'research': 'Deep Research / QA',
  'tool-use': 'Tool Use',
};

const styles = stylex.create({
  // Section heading above a labeled group of fields/cards.
  sectionLabel: {
    fontSize: cssVar.fontSizeSM,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  // Selectable preset card — tonal, bordered, with a hover wash, a visible
  // focus ring, and a primary-tinted selected state.
  presetCard: {
    cursor: 'pointer',
    position: 'relative',
    padding: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadius,
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
    transition: {
      'default': 'border-color 0.15s ease, background 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  presetCardSelected: {
    borderColor: { 'default': cssVar.colorPrimaryBorder, ':hover': cssVar.colorPrimaryBorder },
    backgroundColor: { 'default': cssVar.colorPrimaryBg, ':hover': cssVar.colorPrimaryBg },
  },
  presetGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '8px',
  },
  presetIcon: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
  },
  selectedMark: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '18px',
    height: '18px',
    borderRadius: '999px',
    color: cssVar.colorBgContainer,
    backgroundColor: cssVar.colorPrimary,
    backgroundImage: 'none',
  },
});

export interface DatasetEditContentProps {
  dataset: {
    description?: string | null;
    evalMode?: string | null;
    id: string;
    metadata?: Record<string, unknown> | null;
    name: string;
  };
  formId: string;
  onLoadingChange?: (loading: boolean) => void;
  onSuccess?: () => void;
}

const DatasetEditContent: FC<DatasetEditContentProps> = ({
  dataset,
  formId,
  onLoadingChange,
  onSuccess,
}) => {
  const { t } = useTranslation('eval');
  const { close } = useModalContext();

  const [selectedPreset, setSelectedPreset] = useState<string>(
    () => (dataset.metadata?.preset as string) || 'custom',
  );

  const presetsByCategory = getPresetsByCategory();
  const orderedCategories = Object.entries(presetsByCategory).filter(
    ([, presets]) => presets.length > 0,
  );

  /** Submit failure shown below the form; the modal stays open with the user's input. */
  const [error, setError] = useState<InlineErrorState | undefined>();

  const handleFinish = async (values: any) => {
    setError(undefined);
    onLoadingChange?.(true);
    try {
      await agentEvalService.updateDataset({
        description: values.description?.trim() || undefined,
        evalConfig:
          (values.evalMode === 'llm-rubric' ||
            values.evalMode === 'rule-checklist' ||
            values.evalMode === 'answer-relevance') &&
          values.evalConfig?.judgePrompt
            ? values.evalConfig
            : null,
        evalMode: values.evalMode || null,
        id: dataset.id,
        metadata: {
          ...dataset.metadata,
          preset: selectedPreset,
        },
        name: values.name.trim(),
      });
      toast.success(t('dataset.edit.success'));
      close();
      onSuccess?.();
    } catch (cause) {
      console.error('Failed to update eval dataset:', cause);
      setError(toInlineError(t('dataset.edit.failedRetry'), cause));
    } finally {
      onLoadingChange?.(false);
    }
  };

  const evalConfig = (dataset as any).evalConfig;
  const form = useForm({
    initialValues: {
      description: dataset.description || '',
      evalConfig: {
        criteria: evalConfig?.criteria,
        judgePrompt: evalConfig?.judgePrompt,
        model: evalConfig?.model ?? 'gpt-5-nano',
        provider: evalConfig?.provider ?? 'aihubmix',
        systemRole: evalConfig?.systemRole,
      },
      evalMode: dataset.evalMode || undefined,
      name: dataset.name,
    },
    onSubmit: handleFinish,
    onValuesChange: () => setError(undefined),
  });
  const evalModeValue = useWatch(form, 'evalMode');

  return (
    <Form form={form} id={formId} layout="vertical">
      <Form.Field
        label={t('dataset.create.name.label')}
        name="name"
        required={t('dataset.create.nameRequired')}
      >
        <Input autoFocus placeholder={t('dataset.create.name.placeholder')} />
      </Form.Field>

      <Form.Field label={t('dataset.create.description.label')} name="description">
        <TextArea placeholder={t('dataset.create.description.placeholder')} rows={3} />
      </Form.Field>

      <Form.Field extra={t('dataset.evalMode.hint')} label={t('evalMode.label')} name="evalMode">
        <Select
          allowClear
          placeholder={t('evalMode.placeholder')}
          optionRender={(option) => (
            <Flexbox gap={4} style={{ paddingBlock: 4 }}>
              <div>{option.label}</div>
              <Text fontSize={12} type="secondary">
                {t(`evalMode.${option.value}.desc` as any)}
              </Text>
            </Flexbox>
          )}
          options={[
            { label: t('evalMode.equals'), value: 'equals' },
            { label: t('evalMode.contains'), value: 'contains' },
            { label: t('evalMode.llm-rubric'), value: 'llm-rubric' },
            { label: t('evalMode.rule-checklist'), value: 'rule-checklist' },
            { label: t('evalMode.answer-relevance'), value: 'answer-relevance' },
            { label: t('evalMode.external'), value: 'external' },
          ]}
        />
      </Form.Field>

      {(evalModeValue === 'llm-rubric' ||
        evalModeValue === 'rule-checklist' ||
        evalModeValue === 'answer-relevance') && (
        <>
          <Form.Field label={t('evalMode.provider.label')} name="evalConfig.provider">
            <TextArea placeholder={t('evalMode.provider.placeholder')} rows={1} />
          </Form.Field>
          <Form.Field label={t('evalMode.model.label')} name="evalConfig.model">
            <TextArea placeholder={t('evalMode.model.placeholder')} rows={1} />
          </Form.Field>
          <Form.Field label={t('evalMode.systemRole.label')} name="evalConfig.systemRole">
            <TextArea placeholder={t('evalMode.systemRole.placeholder')} rows={3} />
          </Form.Field>
          <Form.Field label={t('evalMode.criteria.label')} name="evalConfig.criteria">
            <TextArea placeholder={t('evalMode.criteria.placeholder')} rows={3} />
          </Form.Field>
          <Form.Field label={t('evalMode.prompt.label')} name="evalConfig.judgePrompt">
            <TextArea placeholder={t('evalMode.prompt.placeholder')} rows={3} />
          </Form.Field>
        </>
      )}

      {/* Preset picker — selectable cards grouped by category. */}
      <Flexbox gap={12} style={{ marginBlockStart: 4 }}>
        <span {...stylex.props(styles.sectionLabel)}>{t('dataset.create.preset.label')}</span>
        {orderedCategories.map(([category, presets]) => (
          <Flexbox gap={8} key={category}>
            <Text color={cssVar.colorTextTertiary} fontSize={12}>
              {CATEGORY_LABELS[category] || category}
            </Text>
            <div {...stylex.props(styles.presetGrid)}>
              {presets.map((preset) => {
                const isSelected = selectedPreset === preset.id;
                return (
                  <div
                    aria-pressed={isSelected}
                    {...stylex.props(styles.presetCard, isSelected && styles.presetCardSelected)}
                    key={preset.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedPreset(preset.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedPreset(preset.id);
                      }
                    }}
                  >
                    <Flexbox horizontal align="flex-start" gap={12}>
                      <Center
                        className={stylex.props(styles.presetIcon).className}
                        flex="none"
                        height={36}
                        width={36}
                      >
                        <Icon icon={preset.icon} size={ICON_SIZE.lg} />
                      </Center>
                      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
                        <Text ellipsis weight={500}>
                          {preset.name}
                        </Text>
                        <Text ellipsis color={cssVar.colorTextTertiary} fontSize={12}>
                          {preset.description}
                        </Text>
                      </Flexbox>
                      {isSelected && (
                        <span {...stylex.props(styles.selectedMark)}>
                          <Icon icon={CheckIcon} size={ICON_SIZE.xs} />
                        </span>
                      )}
                    </Flexbox>
                  </div>
                );
              })}
            </div>
          </Flexbox>
        ))}
      </Flexbox>
      {error && <InlineErrorText detail={error.detail}>{error.summary}</InlineErrorText>}
    </Form>
  );
};

export default DatasetEditContent;
