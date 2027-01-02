import { cssVar, Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AssigneeAvatar from '@/features/AgentTasks/features/AssigneeAvatar';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { useTaskStore } from '@/store/task';
import { oneLineEllipsis } from '@/styles';

import { useLiveRun } from './useLiveRun';

const Title = memo(() => {
  const { t } = useTranslation('chat');
  const taskId = useChatStore(chatPortalSelectors.taskResultId);
  const detail = useTaskStore((state) =>
    taskId ? state.taskDetailMap[state.taskRefIndex?.[taskId] ?? taskId] : undefined,
  );
  const liveRun = useLiveRun();
  const agentMeta = useAgentDisplayMeta(liveRun?.agentId);

  // A live run is a conversation, so it is headed like one: who is working,
  // then what this run is about.
  if (liveRun)
    return (
      <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
        <AssigneeAvatar agentId={liveRun.agentId} size={20} />
        <Text fontSize={14} style={{ flexShrink: 0 }} weight={500}>
          {agentMeta?.title ?? liveRun.activity.author?.name}
        </Text>
        <Text
          className={stylex.props(oneLineEllipsis).className}
          fontSize={13}
          style={{ color: cssVar.colorTextSecondary, flex: '0 1 auto', minWidth: 0 }}
        >
          {liveRun.activity.title}
        </Text>
      </Flexbox>
    );

  // The panel is headed by the task itself: the generic "Task result" label
  // only pushed the name aside. It stays as the placeholder until the task loads.
  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
      {detail?.identifier && (
        <Text fontSize={13} style={{ color: cssVar.colorTextTertiary, flexShrink: 0 }}>
          {detail.identifier}
        </Text>
      )}
      <Text
        className={stylex.props(oneLineEllipsis).className}
        fontSize={14}
        style={{ flex: '0 1 auto', minWidth: 0 }}
        weight={500}
      >
        {detail?.name || t('goalDetail.taskResult')}
      </Text>
    </Flexbox>
  );
});

Title.displayName = 'TaskResultPortalTitle';
export default Title;
