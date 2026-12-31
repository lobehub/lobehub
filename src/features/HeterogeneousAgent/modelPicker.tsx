import type { ServerDefaultHeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import {
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the model tags render inside lobe-ui Select's trigger value, no slot reaches them
  createStaticStyles,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import type { LobeDefaultAiModelListItem } from 'model-bank';

import { ModelItemRender, TAG_CLASSNAME } from '@/components/ModelSelect';

export const MODEL_PICKER_STYLE = { minWidth: 200, width: 'initial' } as const;

/** Closed trigger next to the composer send button — hug the label, cap growth. */
export const COMPACT_MODEL_PICKER_STYLE = { maxWidth: 160, minWidth: 0, width: 'auto' } as const;

interface ServerDefaultModel {
  model: string;
}

/** A server deployed before an agent was added can omit that agent's model entry. */
export const resolveServerDefaultAgentModels = (
  models: Partial<Record<ServerDefaultHeterogeneousAgentType, ServerDefaultModel[]>> | undefined,
  agentType: ServerDefaultHeterogeneousAgentType | undefined,
): ServerDefaultModel[] => (agentType ? (models?.[agentType] ?? []) : []);

const styles = stylex.create({
  compactLabel: {
    maxWidth: '100%',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  picker: css`
    .${TAG_CLASSNAME} {
      display: none;
    }
  `,
}));

/** Class names: `compactLabel` for a plain span, `picker` for the Select root. */
export const modelPickerStyles = {
  compactLabel: stylex.props(styles.compactLabel).className,
  picker: fallback.picker,
};

export const resolveServerDefaultModelMeta = (
  model: string,
  builtinAiModelList: LobeDefaultAiModelListItem[],
) =>
  builtinAiModelList.find((item) => item.id === model && item.providerId === 'lobehub') ??
  builtinAiModelList.find((item) => item.id === model);

/** Closed-trigger text. Prefer Select's public `title`, not extra option fields. */
export const compactModelTriggerText = (option: { title?: string; value?: unknown }) => {
  const value = String(option.value ?? '');
  const modelId = value.includes('/') ? value.slice(value.indexOf('/') + 1) : value;
  return option.title || modelId;
};

export const buildServerDefaultModelOptions = (
  models: ServerDefaultModel[],
  builtinAiModelList: LobeDefaultAiModelListItem[],
) =>
  models.map(({ model }) => {
    const meta = resolveServerDefaultModelMeta(model, builtinAiModelList);
    const title = meta?.displayName ?? model;

    return {
      label: (
        <ModelItemRender
          displayName={meta?.displayName}
          id={model}
          releasedAt={meta?.releasedAt}
          showInfoTag={false}
        />
      ),
      title,
      value: model,
    };
  });
