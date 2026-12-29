'use client';

import { ToolResult, ToolResultFields } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import ToolTag from '@/features/ToolTag';

import type { UpdateAgentConfigParams, UpdateConfigState } from '../../types';

/** Fields people know by name in the agent's settings. Others keep the name the model used. */
const FIELD_LABELS = {
  avatar: 'toolResult.agent.avatar',
  description: 'toolResult.agent.description',
  model: 'toolResult.agent.model',
  openingMessage: 'toolResult.agent.openingMessage',
  openingQuestions: 'toolResult.agent.openingQuestions',
  plugins: 'toolResult.agent.plugins',
  provider: 'toolResult.agent.provider',
  systemRole: 'toolResult.agent.systemRole',
  tags: 'toolResult.agent.tags',
  title: 'toolResult.agent.title',
} as const;

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

const toText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(toText).join(', ');
  return JSON.stringify(value) ?? String(value);
};

const FieldValue = memo<{ field: string; value: unknown }>(({ field, value }): ReactNode => {
  const { t } = useTranslation('plugin');

  if (isEmpty(value)) return t('toolResult.change.empty');
  if (field === 'avatar') return <Avatar avatar={toText(value)} shape={'square'} size={24} />;
  if (field === 'plugins' && Array.isArray(value))
    return (
      <Flexbox horizontal gap={12} wrap={'wrap'}>
        {value.map((plugin) => (
          <ToolTag identifier={toText(plugin)} key={toText(plugin)} variant={'compact'} />
        ))}
      </Flexbox>
    );
  return toText(value);
});

FieldValue.displayName = 'ConfigFieldValue';

/** What the call set, and what it was before. */
const UpdateConfig = memo<BuiltinRenderProps<UpdateAgentConfigParams, UpdateConfigState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const { config, meta, togglePlugin } = pluginState || {};

    const items = [config, meta].flatMap((change) =>
      (change?.updatedFields ?? []).map((field) => {
        const before = (change?.previousValues as Record<string, unknown> | undefined)?.[field];
        const label = FIELD_LABELS[field as keyof typeof FIELD_LABELS];

        return {
          label: label ? t(label) : field,
          value: (
            <Flexbox gap={2}>
              <div>
                <FieldValue
                  field={field}
                  value={(change?.newValues as Record<string, unknown> | undefined)?.[field]}
                />
              </div>
              {!isEmpty(before) && field !== 'avatar' && field !== 'plugins' && (
                <Text ellipsis={{ rows: 2 }} fontSize={12} type={'secondary'}>
                  {t('toolResult.change.before', { value: toText(before) })}
                </Text>
              )}
            </Flexbox>
          ),
        };
      }),
    );

    if (items.length === 0 && !togglePlugin?.pluginId) return null;

    return (
      <ToolResult>
        <ToolResultFields
          items={[
            {
              label:
                togglePlugin &&
                t(
                  togglePlugin.enabled
                    ? 'builtins.builtin-agent-builder.inspector.enablePlugin'
                    : 'builtins.builtin-agent-builder.inspector.disablePlugin',
                ),
              value: togglePlugin?.pluginId && (
                <ToolTag identifier={togglePlugin.pluginId} variant={'compact'} />
              ),
            },
            ...items,
          ]}
        />
      </ToolResult>
    );
  },
);

UpdateConfig.displayName = 'UpdateConfig';

export default UpdateConfig;
