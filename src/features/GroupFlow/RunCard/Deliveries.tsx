import { type FlowRun, stripVerdict } from '@lobechat/builtin-tool-group-management';
import { Button, Flexbox, Markdown, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import { useGroupPanelStore } from '../store';

const styles = stylex.create({
  body: {
    overflow: 'hidden',
    maxHeight: '180px',
    padding: '12px',
    borderRadius: '8px',
    backgroundColor: cssVar.colorFillQuaternary,
    maskImage: 'linear-gradient(to bottom, black calc(100% - 32px), transparent)',
  },
});

/** What each member handed in, one at a time. */
const Deliveries = memo<{ groupId?: string; run: FlowRun }>(({ groupId, run }) => {
  const { t } = useTranslation('agentGroup');
  const getName = useFlowPersonName(groupId);
  const openOutput = useGroupPanelStore((s) => s.openOutput);
  const results = run.steps.flatMap((item) =>
    item.step.type === 'agents'
      ? item.members
          .filter((member) => member.status === 'completed')
          .map((member) => ({ member, step: item.step }))
      : [],
  );
  const [picked, setPicked] = useState<string>();
  const current = results.find((item) => item.member.messageId === picked);

  if (results.length === 0) return null;

  return (
    <Flexbox gap={8}>
      <Flexbox horizontal align={'center'} gap={4} wrap={'wrap'}>
        <Text fontSize={12} type={'secondary'}>
          {t('flow.run.deliveries')}
        </Text>
        {results.map(({ member, step }) => (
          <Button
            icon={<FlowAvatar agentId={member.agentId} groupId={groupId} size={16} />}
            key={member.messageId}
            size={'small'}
            title={step.title}
            variant={picked === member.messageId ? 'secondary' : 'ghost'}
            onClick={() => setPicked(picked === member.messageId ? undefined : member.messageId)}
          >
            {getName(member.agentId)}
          </Button>
        ))}
      </Flexbox>
      {current && (
        <Flexbox gap={4}>
          <div {...stylex.props(styles.body)}>
            <Markdown fontSize={13} variant={'chat'}>
              {stripVerdict(current.member.content)}
            </Markdown>
          </div>
          <Flexbox horizontal>
            <Button
              size={'small'}
              variant={'ghost'}
              onClick={() => openOutput(current.member.messageId)}
            >
              {t('flow.run.readAll')}
            </Button>
          </Flexbox>
        </Flexbox>
      )}
    </Flexbox>
  );
});

Deliveries.displayName = 'FlowDeliveries';

export default Deliveries;
