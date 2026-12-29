import type { ChatTopic } from '@lobechat/types';
import { type DropdownItem, Icon } from '@lobehub/ui';
import { ArrowLeftRight, Stethoscope } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useTopicBugReportMenuItem } from '@/business/client/hooks/useTopicBugReportMenuItem';
import { useGuestRun } from '@/features/ChannelRunTopics/useGuestRun';
import { openTopicDoctorModal } from '@/features/TopicDoctorModal';
import { useSwitchTopicEngine } from '@/features/TopicEngine/useSwitchTopicEngine';
import { useTopicEngineChoice } from '@/features/TopicEngine/useTopicEngine';
import { usePermission } from '@/hooks/usePermission';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

interface TopicInspectItemsParams {
  agentId?: string;
  id?: string;
  /** Claude Code, Codex, …: they bring their own engine. */
  isHeterogeneous?: boolean;
  onEngineSwitched?: () => unknown;
  /** The host's own row, when the chat store has none. */
  row?: Pick<ChatTopic, 'metadata'> & Partial<Pick<ChatTopic, 'createdAt'>>;
  threadId?: string;
}

/**
 * Checks on how a conversation runs: its message chain, a bug report, its
 * engine. They belong where the conversation is open and the problem visible.
 */
export const useTopicInspectItems = ({
  agentId,
  id,
  isHeterogeneous,
  onEngineSwitched,
  row,
  threadId,
}: TopicInspectItemsParams): DropdownItem[] => {
  const { t } = useTranslation('topic');
  const { allowed: canEdit } = usePermission('edit_own_content');
  const isGuestRun = !!useGuestRun(id);
  const enableBugReport = useUserStore(labPreferSelectors.enableTopicBugReport);
  const bugReportItem = useTopicBugReportMenuItem({ agentId, threadId, topicId: id });
  const engine = useTopicEngineChoice({ agentId, row, topicId: id });
  const switchEngine = useSwitchTopicEngine();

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
      engine &&
        !isHeterogeneous && {
          disabled: !canEdit,
          icon: <Icon icon={ArrowLeftRight} />,
          key: 'switchEngine',
          label: t(engine === 'go-v1' ? 'engine.switchToPrevious' : 'engine.switchToNew'),
          onClick: () => {
            if (canEdit)
              void switchEngine(id, engine === 'go-v1' ? 'legacy' : 'go-v1', onEngineSwitched);
          },
        },
    ];
    return items.filter(Boolean) as DropdownItem[];
  }, [
    agentId,
    bugReportItem,
    canEdit,
    enableBugReport,
    engine,
    id,
    isGuestRun,
    isHeterogeneous,
    onEngineSwitched,
    switchEngine,
    t,
  ]);
};
