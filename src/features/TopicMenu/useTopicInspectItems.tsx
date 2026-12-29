import { type DropdownItem, Icon } from '@lobehub/ui';
import { PlayCircle, Stethoscope } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useTopicBugReportMenuItem } from '@/business/client/hooks/useTopicBugReportMenuItem';
import { useGuestRun } from '@/features/ChannelRunTopics/useGuestRun';
import { openTopicDoctorModal } from '@/features/TopicDoctorModal';
import { useHarnessSettings } from '@/hooks/useHarnessSettings';
import { usePermission } from '@/hooks/usePermission';
import { useUpgradeTopicHarness } from '@/hooks/useUpgradeTopicHarness';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

interface TopicInspectItemsParams {
  agentId?: string;
  /** The harness the host's own row carries, when the chat store has no row. */
  harness?: string;
  id?: string;
  /** Claude Code, Codex, …: they bring their own engine. */
  isHeterogeneous?: boolean;
  onUpgraded?: () => unknown;
  threadId?: string;
}

/**
 * Checks on how a conversation runs: its message chain, a bug report, its
 * engine. They belong where the conversation is open and the problem visible.
 */
export const useTopicInspectItems = ({
  agentId,
  harness,
  id,
  isHeterogeneous,
  onUpgraded,
  threadId,
}: TopicInspectItemsParams): DropdownItem[] => {
  const { t } = useTranslation('topic');
  const { allowed: canEdit } = usePermission('edit_own_content');
  const isGuestRun = !!useGuestRun(id);
  const enableBugReport = useUserStore(labPreferSelectors.enableTopicBugReport);
  const bugReportItem = useTopicBugReportMenuItem({ agentId, threadId, topicId: id });
  const showHarness = useHarnessSettings(agentId);
  const upgradeTopicHarness = useUpgradeTopicHarness();
  const bound = useChatStore(
    (s) => !!id && topicSelectors.getTopicById(id)(s)?.metadata?.harness === 'go-v1',
  );
  const upgraded = bound || harness === 'go-v1';

  return useMemo(() => {
    if (!id) return [];
    const items = [
      !isGuestRun && {
        disabled: !canEdit,
        icon: <Icon icon={Stethoscope} />,
        key: 'diagnose',
        label: t('actions.diagnose'),
        onClick: () => {
          openTopicDoctorModal({ agentId, topicId: id });
        },
        sfSymbol: 'stethoscope',
      },
      enableBugReport && bugReportItem,
      !isGuestRun &&
        (showHarness || upgraded) &&
        !isHeterogeneous && {
          disabled: !canEdit || upgraded,
          icon: <Icon icon={PlayCircle} />,
          key: 'newHarness',
          label: t(upgraded ? 'actions.usingNewHarness' : 'actions.useNewHarness'),
          onClick: () => {
            if (canEdit && !upgraded) upgradeTopicHarness(id, onUpgraded);
          },
        },
    ];
    return items.filter(Boolean) as DropdownItem[];
  }, [
    agentId,
    bugReportItem,
    canEdit,
    enableBugReport,
    id,
    isGuestRun,
    isHeterogeneous,
    onUpgraded,
    showHarness,
    t,
    upgradeTopicHarness,
    upgraded,
  ]);
};
