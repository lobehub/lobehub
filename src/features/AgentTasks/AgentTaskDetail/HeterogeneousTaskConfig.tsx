import type { HeterogeneousRuntimeConfigField } from '@lobechat/types';
import { Button, cssVar, Flexbox, Icon, Popover, Tag, Text } from '@lobehub/ui';
import { TerminalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

/** The assignee and resource-scoped pin whose effective configuration is being inspected. */
interface HeterogeneousTaskConfigProps {
  /** Effective values and their individual configuration sources. */
  fields: HeterogeneousRuntimeConfigField[];
  /** Whether this is the next Task run or an existing Topic. */
  source: 'task' | 'topic' | 'run';
}

/**
 * Displays inspectable external runtime settings and their per-field sources.
 *
 * Use when:
 * - A Task assignee executes through an external runtime.
 * - A Task Topic has its own pinned configuration.
 *
 * Expects:
 * - The owner-scoped provider and pin, never the surrounding chat's active Agent.
 *
 * Returns:
 * - A keyboard-accessible inspector, also available to read-only viewers.
 */
export const HeterogeneousTaskConfig = ({ fields, source }: HeterogeneousTaskConfigProps) => {
  const { t } = useTranslation('chat');
  const selection = fields.find((field) => field.key === 'model' || field.key === 'mode')?.value;
  const valueLabel = (value: string) =>
    value === 'default' ? t('taskDetail.runtimeConfig.cliDefault') : value;

  return (
    <Popover
      placement={'bottomLeft'}
      styles={{ content: { maxWidth: 'calc(100vw - 32px)', padding: 16, width: 380 } }}
      trigger={'click'}
      content={
        <Flexbox gap={12}>
          <Text weight={500}>{t('taskDetail.runtimeConfig.title')}</Text>
          <Text fontSize={12} type={'secondary'}>
            {t(`taskDetail.runtimeConfig.${source}Scope`)}
          </Text>
          {fields.map((field) => (
            <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} key={field.key}>
              <Text fontSize={12} style={{ width: 64 }}>
                {t(`taskDetail.runtimeConfig.field.${field.key}`)}
              </Text>
              <Text fontSize={12} style={{ flex: 1, overflowWrap: 'anywhere' }}>
                {valueLabel(field.value)}
              </Text>
              <Tag>{t(`taskDetail.runtimeConfig.source.${field.source}`)}</Tag>
            </Flexbox>
          ))}
          <Text fontSize={12} type={'secondary'}>
            {t('taskDetail.runtimeConfig.defaultsNote')}
          </Text>
        </Flexbox>
      }
    >
      <Button
        aria-label={t('taskDetail.runtimeConfig.title')}
        icon={<Icon color={cssVar.colorTextTertiary} icon={TerminalIcon} size={ICON_SIZE.md} />}
        size={'small'}
        variant={'ghost'}
        style={{
          fontSize: 'inherit',
          gap: 8,
          height: '100%',
          justifyContent: 'flex-start',
          minHeight: 'inherit',
          minWidth: 0,
          paddingInline: 8,
          width: '100%',
        }}
      >
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {fields.find((field) => field.key === 'runtime')?.value}
          {selection && ` · ${valueLabel(selection)}`}
        </span>
      </Button>
    </Popover>
  );
};
