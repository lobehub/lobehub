'use client';

import { Button, Center, Empty, Flexbox, Icon, toast } from '@lobehub/ui';
import { FileTextIcon, PlusIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { agentDocumentService } from '@/services/agentDocument';
import { isMobileSurface } from '@/utils/mobileSurface';

import { buildAgentDocumentPath } from '../navigation';

/**
 * Center landing for `/agent/:aid/docs` when no document is open — e.g. after
 * deleting the doc that was being viewed. The right panel keeps showing the full
 * document tree, so this is guidance + a create shortcut, not a second list.
 */
const AgentDocumentsEmpty = memo(() => {
  const { t } = useTranslation('chat');
  const { aid } = useParams<{ aid: string }>();
  const agentId = aid ?? '';
  const navigate = useWorkspaceAwareNavigate();

  const [creating, setCreating] = useState(false);

  const handleCreate = async () => {
    if (!agentId || creating) return;
    setCreating(true);
    try {
      const created = await agentDocumentService.createDocument({
        agentId,
        content: '',
        title: t('workingPanel.resources.tree.untitledDocument'),
      });
      const documentId = (created as { documentId?: string })?.documentId;
      // Fall back to staying on the index: the service already revalidated the
      // list, so the new doc shows up in the right panel for the user to open.
      if (documentId) navigate(buildAgentDocumentPath(agentId, documentId));
    } catch (error) {
      toast.error(
        error instanceof Error
          ? `${t('workingPanel.resources.tree.createError')}: ${error.message}`
          : t('workingPanel.resources.tree.createError'),
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <Center flex={1} height={'100%'} padding={24} width={'100%'}>
      <Flexbox align={'center'} gap={16}>
        <Empty
          icon={FileTextIcon}
          title={t('agentDocument.emptyTitle')}
          description={t(
            isMobileSurface()
              ? 'agentDocument.emptyDescriptionMobile'
              : 'agentDocument.emptyDescription',
          )}
        />
        <Button
          icon={<Icon icon={PlusIcon} />}
          loading={creating}
          variant={'primary'}
          onClick={handleCreate}
        >
          {t('workingPanel.resources.tree.newDocument')}
        </Button>
      </Flexbox>
    </Center>
  );
});

AgentDocumentsEmpty.displayName = 'AgentDocumentsEmpty';

export default AgentDocumentsEmpty;
