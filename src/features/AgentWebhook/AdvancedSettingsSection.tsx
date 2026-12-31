'use client';

import type { GenericWebhookTopicMode } from '@lobechat/types';
import { Accordion, Flexbox, Segmented, Switch, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import FormField from './FormField';
import TopicPicker from './TopicPicker';
import type { WebhookTopicOption } from './useWebhookTopics';

const styles = stylex.create({
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
  warning: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorWarning },
});

interface AdvancedSettingsSectionProps {
  agentId: string;
  autoApprove: boolean;
  deliversToChannel: boolean;
  onAutoApproveChange: (value: boolean) => void;
  onTopicChange: (topic: WebhookTopicOption | undefined) => void;
  onTopicModeChange: (mode: GenericWebhookTopicMode) => void;
  topic?: WebhookTopicOption;
  topicMode: GenericWebhookTopicMode;
}

/**
 * Collapsible execution settings shared by webhook creation and configuration: topic mode
 * (new vs shared topic) and tool auto-approval.
 */
const AdvancedSettingsSection = ({
  agentId,
  autoApprove,
  deliversToChannel,
  onAutoApproveChange,
  onTopicChange,
  onTopicModeChange,
  topic,
  topicMode,
}: AdvancedSettingsSectionProps) => {
  const { t } = useTranslation('agent');

  return (
    <Accordion
      defaultValue={[]}
      indicatorPlacement={'start'}
      variant={'borderless'}
      items={[
        {
          children: (
            <Flexbox gap={16} paddingBlock={4}>
              <FormField
                label={t('webhook.form.topicMode.label')}
                hint={t(
                  topicMode === 'reuse'
                    ? 'webhook.form.topicMode.reuseHint'
                    : 'webhook.form.topicMode.newHint',
                )}
              >
                <Segmented
                  block
                  value={topicMode}
                  options={[
                    { label: t('webhook.topicMode.new'), value: 'new' },
                    { label: t('webhook.topicMode.reuse'), value: 'reuse' },
                  ]}
                  onChange={(value) => onTopicModeChange(value as GenericWebhookTopicMode)}
                />
              </FormField>
              {topicMode === 'reuse' && agentId && (
                <FormField hint={t('webhook.topic.hint')} label={t('webhook.topic.label')}>
                  <TopicPicker agentId={agentId} value={topic} onChange={onTopicChange} />
                </FormField>
              )}
              <Flexbox gap={6}>
                <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
                  <Text weight={500}>{t('webhook.form.autoApprove.label')}</Text>
                  <Switch checked={autoApprove} onChange={onAutoApproveChange} />
                </Flexbox>
                <span {...stylex.props(autoApprove ? styles.warning : styles.hint)}>
                  {autoApprove
                    ? t(
                        deliversToChannel
                          ? 'webhook.delivery.autoApproveOn'
                          : 'webhook.form.autoApprove.onHint',
                      )
                    : t(
                        deliversToChannel
                          ? 'webhook.delivery.autoApproveOff'
                          : 'webhook.form.autoApprove.offHint',
                      )}
                </span>
              </Flexbox>
            </Flexbox>
          ),
          key: 'advanced',
          title: t('webhook.form.advanced'),
        },
      ]}
    />
  );
};

export default AdvancedSettingsSection;
