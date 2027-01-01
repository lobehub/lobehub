'use client';

import type { GenericWebhookTopicMode } from '@lobechat/types';
import { Flexbox, Icon, Segmented, Switch, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { motionTokens } from '@/styles/motion.stylex';

import TopicPicker from './TopicPicker';
import type { WebhookTopicOption } from './useWebhookTopics';

const styles = stylex.create({
  body: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  card: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainerSecondary,
  },
  chevron: {
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  control: {
    flex: 'none',
  },
  header: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    inlineSize: '100%',
    paddingBlock: '12px',
    paddingInline: '16px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    font: 'inherit',
    fontSize: '14px',
    color: cssVar.colorText,
    textAlign: 'start',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    transitionProperty: 'background-color',
    transitionDuration: '150ms',
  },
  hint: {
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
  },
  reveal: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: '0fr',
    opacity: 0,
    visibility: 'hidden',
    transitionProperty: 'grid-template-rows, opacity, visibility',
    transitionDuration: {
      'default': `${motionTokens.springNoBounceDuration}, 200ms, 200ms`,
      '@media (prefers-reduced-motion: reduce)': '0s',
    },
    transitionTimingFunction: `${motionTokens.springNoBounce}, ease, ease`,
  },
  revealClip: {
    minInlineSize: 0,
    minBlockSize: 0,
    overflow: 'hidden',
  },
  revealOpen: {
    gridTemplateRows: '1fr',
    opacity: 1,
    visibility: 'visible',
  },
  row: {
    display: 'flex',
    flexDirection: 'column',
    paddingBlock: '12px',
    paddingInline: '16px',
  },
  rowBorder: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  rowMain: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    rowGap: '12px',
    columnGap: '16px',
  },
  rowText: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '240px',
    flexDirection: 'column',
    gap: '4px',
    minInlineSize: 0,
  },
  summary: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  topicPickerWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    paddingBlockStart: '12px',
  },
  warning: {
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorWarningText,
  },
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
  const [open, setOpen] = useState(false);

  const summary = [
    t(topicMode === 'reuse' ? 'webhook.topicMode.reuse' : 'webhook.topicMode.new'),
    ...(autoApprove ? [t('webhook.autoApproveTag')] : []),
  ].join(' · ');

  return (
    <div {...stylex.props(styles.card)}>
      <button
        aria-expanded={open}
        type={'button'}
        {...stylex.props(styles.header)}
        onClick={() => setOpen((current) => !current)}
      >
        <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
          <Icon
            className={stylex.props(styles.chevron).className}
            icon={open ? ChevronDownIcon : ChevronRightIcon}
          />
          <Text weight={600}>{t('webhook.form.advanced')}</Text>
        </Flexbox>
        {!open && <span {...stylex.props(styles.summary)}>{summary}</span>}
      </button>

      <div aria-hidden={!open} {...stylex.props(styles.reveal, open && styles.revealOpen)}>
        <div {...stylex.props(styles.revealClip)}>
          <div {...stylex.props(styles.body)}>
            <div {...stylex.props(styles.row)}>
              <div {...stylex.props(styles.rowMain)}>
                <div {...stylex.props(styles.rowText)}>
                  <Text weight={500}>{t('webhook.form.topicMode.label')}</Text>
                  <span {...stylex.props(styles.hint)}>
                    {t(
                      topicMode === 'reuse'
                        ? 'webhook.form.topicMode.reuseHint'
                        : 'webhook.form.topicMode.newHint',
                    )}
                  </span>
                </div>
                <div {...stylex.props(styles.control)}>
                  <Segmented
                    size={'small'}
                    value={topicMode}
                    options={[
                      { label: t('webhook.topicMode.new'), value: 'new' },
                      { label: t('webhook.topicMode.reuse'), value: 'reuse' },
                    ]}
                    onChange={(value) => onTopicModeChange(value as GenericWebhookTopicMode)}
                  />
                </div>
              </div>
              {agentId && (
                <div
                  aria-hidden={topicMode !== 'reuse'}
                  {...stylex.props(styles.reveal, topicMode === 'reuse' && styles.revealOpen)}
                >
                  <div {...stylex.props(styles.revealClip)}>
                    <div {...stylex.props(styles.topicPickerWrap)}>
                      <Text style={{ fontSize: 12 }} type={'secondary'} weight={500}>
                        {t('webhook.topic.label')}
                      </Text>
                      <TopicPicker agentId={agentId} value={topic} onChange={onTopicChange} />
                      <span {...stylex.props(styles.hint)}>{t('webhook.topic.hint')}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div {...stylex.props(styles.row, styles.rowBorder)}>
              <div {...stylex.props(styles.rowMain)}>
                <div {...stylex.props(styles.rowText)}>
                  <Text weight={500}>{t('webhook.form.autoApprove.label')}</Text>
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
                </div>
                <div {...stylex.props(styles.control)}>
                  <Switch checked={autoApprove} onChange={onAutoApproveChange} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdvancedSettingsSection;
