import { toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AddAgentMemberModal from '@/features/AddAgentMemberModal';
import { type ProjectDetail, useProjectStore } from '@/store/project';

interface InviteAgentsModalProps {
  detail: ProjectDetail;
  onClose: () => void;
  open: boolean;
}

/** Picks agents to join the project. */
const InviteAgentsModal = ({ detail, onClose, open }: InviteAgentsModalProps) => {
  const { t } = useTranslation('project');
  const addProjectAgents = useProjectStore((s) => s.addProjectAgents);
  const { project } = detail;

  return (
    <AddAgentMemberModal
      existingMembers={(detail.agents ?? []).map((member) => member.agent.id)}
      open={open}
      // Other members cannot see a private agent, so a shared project only takes shared ones.
      sharedOnly={Boolean(project.workspaceId) && project.visibility === 'public'}
      onCancel={onClose}
      onConfirm={async (agentIds) => {
        try {
          await addProjectAgents(project.id, agentIds);
          onClose();
          toast.success(t('members.invited', { count: agentIds.length }));
        } catch (error) {
          console.error('Failed to invite project agents', error);
          toast.error(t('members.inviteFailed'));
          throw error;
        }
      }}
    />
  );
};

export default InviteAgentsModal;
