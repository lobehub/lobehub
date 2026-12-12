'use client';

import { isDesktop } from '@lobechat/const';
import { Button, Flexbox } from '@lobehub/ui';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightMessageWhenScrollSettles } from '@/features/Portal/TopicComments/messageLocator';
import { useChatStore } from '@/store/chat';
import { displayMessageSelectors } from '@/store/chat/selectors';
import { getLocalBackgroundTaskStopper } from '@/store/chat/slices/agentRun/actions/transports/hetero/backgroundTasks';
import { useElectronStore } from '@/store/electron';

import { SectionHeader } from '../SectionHeader';
import { sectionProps } from '../sectionStyles';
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

interface BackgroundTasksSectionProps {
  afterBreak?: boolean;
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
 * Monitor) and builtin `runCommand` calls still running on a device or in the
 * sandbox. Running ones all show; finished ones fold to the most recent few.
 */
export const BackgroundTasksSection = ({
  afterBreak,
  deviceId,
  outputReadable,
}: BackgroundTasksSectionProps) => {
  const { t } = useTranslation('chat');
  const { items, liveOperations } = useBackgroundTasks();
  const [showAllFinished, setShowAllFinished] = useState(false);
  const openLocalFile = useChatStore((s) => s.openLocalFile);
  const topicId = useChatStore((s) => s.activeTopicId);
  const localDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  useShellSettledBroadcast(items, { isDesktop, localDeviceId });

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

  if (items.length === 0) return null;

  const { finished, hiddenCount, running } = groupBackgroundTasks(items, showAllFinished);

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

  return (
    <Flexbox {...sectionProps(afterBreak)}>
      <SectionHeader
        count={running.length > 0 ? running.length : undefined}
        title={t('workingPanel.overview.backgroundTasks.title')}
      />
      {running.map(renderRow)}
      {finished.map(renderRow)}
      {(hiddenCount > 0 || showAllFinished) && (
        <Button
          size={'small'}
          style={{ alignSelf: 'flex-start' }}
          variant={'ghost'}
          onClick={() => setShowAllFinished((value) => !value)}
        >
          {showAllFinished
            ? t('workingPanel.overview.backgroundTasks.collapse')
            : t('workingPanel.overview.backgroundTasks.showAll', { count: hiddenCount })}
        </Button>
      )}
    </Flexbox>
  );
};
