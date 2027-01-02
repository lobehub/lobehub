import { stripVerdict } from '@lobechat/builtin-tool-group-management';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ConversationContext } from '@lobechat/types';
import { CopyButton, Empty, Flexbox, Icon, Markdown, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRightIcon, FileTextIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import { useGroupPanelStore } from '../store';
import type { FlowRuns } from '../useFlowRuns';
import { type FlowOutput, listOutputs, pickMainOutput } from '../useOutputs';

const styles = stylex.create({
  others: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  row: {
    cursor: 'pointer',
    minHeight: '32px',
    paddingInline: '6px',
    borderRadius: '6px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
});

const OutputsTab = memo<{ context: ConversationContext; flowRuns: FlowRuns }>(
  ({ context, flowRuns }) => {
    const { t } = useTranslation('agentGroup');
    const getName = useFlowPersonName(context.groupId);
    const outputId = useGroupPanelStore((s) => s.outputId);
    const openOutput = useGroupPanelStore((s) => s.openOutput);

    const run =
      flowRuns.runs.findLast((item) =>
        item.executions.some((execution) =>
          execution.members.some((member) => member.messageId === outputId),
        ),
      ) ?? flowRuns.latest;
    const outputs = run ? listOutputs(run) : [];
    const current =
      outputs.find((output) => output.member.messageId === outputId) ?? pickMainOutput(outputs);

    if (!current)
      return <Empty description={t('outputs.empty')} icon={FileTextIcon} style={{ padding: 24 }} />;

    const label = (output: FlowOutput) =>
      [
        output.item.step.title,
        output.item.attempts > 1 && t('flow.step.attempt', { count: output.attempt }),
      ]
        .filter(Boolean)
        .join(' · ');
    const others = outputs.filter((output) => output !== current);
    const text = stripVerdict(current.member.content);

    return (
      <Flexbox>
        <Flexbox gap={12} padding={16}>
          <Flexbox horizontal align={'center'} gap={8}>
            <FlowAvatar agentId={current.member.agentId} groupId={context.groupId} size={22} />
            <Text ellipsis weight={500}>
              {label(current)}
            </Text>
            <Text ellipsis fontSize={12} type={'secondary'}>
              {getName(current.member.agentId)}
            </Text>
            <Flexbox flex={1} />
            <CopyButton content={text} size={'small'} />
          </Flexbox>
          <Markdown fontSize={14} variant={'chat'}>
            {text}
          </Markdown>
        </Flexbox>
        {others.length > 0 && (
          <Flexbox gap={2} padding={10} {...stylex.props(styles.others)}>
            <Text fontSize={12} style={{ padding: '4px 6px' }} type={'secondary'}>
              {t('outputs.others')}
            </Text>
            {others.map((output) => (
              <Flexbox
                horizontal
                align={'center'}
                gap={8}
                key={output.member.messageId}
                onClick={() => openOutput(output.member.messageId)}
                {...stylex.props(styles.row)}
              >
                <FlowAvatar agentId={output.member.agentId} groupId={context.groupId} size={18} />
                <Text ellipsis type={output.isSuperseded ? 'secondary' : undefined}>
                  {label(output)}
                </Text>
                <Text ellipsis fontSize={12} type={'secondary'}>
                  {getName(output.member.agentId)}
                </Text>
                <Flexbox flex={1} />
                <Icon
                  color={cssVar.colorTextQuaternary}
                  icon={ChevronRightIcon}
                  size={ICON_SIZE.sm}
                />
              </Flexbox>
            ))}
          </Flexbox>
        )}
      </Flexbox>
    );
  },
);

OutputsTab.displayName = 'GroupPanelOutputs';

export default OutputsTab;
