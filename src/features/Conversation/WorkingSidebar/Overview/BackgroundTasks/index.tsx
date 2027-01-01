'use client';

import { isDesktop } from '@lobechat/const';
import { Flexbox } from '@lobehub/ui';
import { CircleCheckIcon } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightMessageWhenScrollSettles } from '@/features/Portal/TopicComments/messageLocator';
import { useChatStore } from '@/store/chat';
import { displayMessageSelectors } from '@/store/chat/selectors';
import { getLocalBackgroundTaskStopper } from '@/store/chat/slices/agentRun/actions/transports/hetero/backgroundTasks';
import { useElectronStore } from '@/store/electron';

import { ChevronRight, OverviewRow } from '../OverviewRow';
import { SectionHeader } from '../SectionHeader';
import {
  type BackgroundTaskItem,
  groupBackgroundTasks,
  locateToolCall,
  outputDirectoryOf,
  resolveStopRoute,
} from './backgroundTaskList';
import { BackgroundTaskRow } from './BackgroundTaskRow';
import { resolveShellTaskTarget } from './shellTaskList';
import { useBackgroundTasks } from './useBackgroundTasks';
import { useShellSettledBroadcast } from './useShellTaskWatch';

interface BackgroundTasksProps {
  /** Routes the output read to a connected device; empty for this device. */
  deviceId?: string;
  /** Whether this client can read the run's files (this device or a connected one). */
  outputReadable: boolean;
}

const locate = ({ toolCallId }: BackgroundTaskItem) => {
  const state = useChatStore.getState();
  const location = locateToolCall(displayMessageSelectors.mainDisplayChats(state), toolCallId);
  const scrollToMessage = state.mainConversationScrollToMessage;
  if (!location || !scrollToMessage) return;
  requestAnimationFrame(() => {
    scrollToMessage(location.elementId, { align: 'center', smooth: true });
    highlightMessageWhenScrollSettles(location.elementId);
  });
};

/**
 * Background tasks: what a Claude Code run started (`run_in_background` Bash,
 * Monitor) and builtin `runCommand` calls on a device or in the sandbox, as rows
 * that stop, locate and open their output.
 */
const useBackgroundTaskRows = ({ deviceId, outputReadable }: BackgroundTasksProps) => {
  const { items, liveOperations } = useBackgroundTasks();
  const openLocalFile = useChatStore((s) => s.openLocalFile);
  const topicId = useChatStore((s) => s.activeTopicId);
  const localDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);

  const viewOutput = useCallback(
    (path: string) =>
      openLocalFile({
        allowExternalFilePreview: true,
        deviceId,
        filePath: path,
        workingDirectory: outputDirectoryOf(path),
      }),
    [deviceId, openLocalFile],
  );

  const renderRow = (item: BackgroundTaskItem) => {
    const shellTarget = item.shell
      ? resolveShellTaskTarget(item.shell, { isDesktop, localDeviceId })
      : undefined;
    const stopRoute = item.shell
      ? shellTarget && 'shell'
      : resolveStopRoute(
          liveOperations,
          item.task.operationId,
          !!item.task.operationId && !!getLocalBackgroundTaskStopper(item.task.operationId),
        );

    return (
      <BackgroundTaskRow
        item={item}
        key={item.messageId}
        shellTarget={shellTarget}
        stopRoute={stopRoute}
        topicId={topicId}
        onLocate={locate}
        onViewOutput={outputReadable ? viewOutput : undefined}
      />
    );
  };

  return { groups: groupBackgroundTasks(items), items, localDeviceId, renderRow };
};

/** The tasks still running: part of what the agent is doing now. */
export const RunningBackgroundTasks = (props: BackgroundTasksProps) => {
  const { t } = useTranslation('chat');
  const { groups, items, localDeviceId, renderRow } = useBackgroundTaskRows(props);
  // Mounted once in the Overview, so a shell task that settles is broadcast once.
  useShellSettledBroadcast(items, { isDesktop, localDeviceId });

  if (groups.running.length === 0) return null;

  return (
    <Flexbox gap={1}>
      <SectionHeader
        count={groups.running.length}
        title={t('workingPanel.overview.backgroundTasks.title')}
      />
      {groups.running.map(renderRow)}
    </Flexbox>
  );
};

/**
 * Tasks that have ended. Failed and interrupted ones stay listed; the ones that ended as asked
 * fold behind a count, so a long session does not push the rest of the Overview down.
 */
export const FinishedBackgroundTasks = (props: BackgroundTasksProps) => {
  const { t } = useTranslation('chat');
  const { groups, renderRow } = useBackgroundTaskRows(props);
  const [expanded, setExpanded] = useState(false);
  const { attention, settled } = groups;

  if (attention.length === 0 && settled.length === 0) return null;

  return (
    <Flexbox gap={1}>
      <SectionHeader title={t('workingPanel.overview.backgroundTasks.finishedTitle')} />
      {attention.map(renderRow)}
      {settled.length > 0 && (
        <OverviewRow
          icon={CircleCheckIcon}
          trailing={<ChevronRight rotated={expanded} />}
          value={t('workingPanel.overview.backgroundTasks.finishedCount', {
            count: settled.length,
          })}
          onClick={() => setExpanded((value) => !value)}
        />
      )}
      {expanded && settled.map(renderRow)}
    </Flexbox>
  );
};
