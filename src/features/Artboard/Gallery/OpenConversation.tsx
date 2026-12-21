import { ActionIcon } from '@lobehub/ui';
import { MessageSquareIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { useBoard } from '../BoardContext';
import { useConversationPath } from './useConversationPath';

const OpenConversation = ({ onLeave }: { onLeave?: () => void }) => {
  const { t } = useTranslation('project');
  const navigate = useWorkspaceAwareNavigate();
  const { id, topicId } = useBoard().artboard;
  const path = useConversationPath(topicId, id);
  if (!path) return null;

  return (
    <ActionIcon
      icon={MessageSquareIcon}
      size={'small'}
      title={t('artboard.gallery.openConversation')}
      onClick={() => {
        onLeave?.();
        navigate(path);
      }}
    />
  );
};

export default OpenConversation;
