'use client';

import { ActionIcon } from '@lobehub/ui';
import { Maximize2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import PortalChromeHeader from '@/features/Portal/components/Header';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useChatStore } from '@/store/chat';
import { useHeaderActionSize } from '@/styles/density';

import { usePortalSkill } from './context';
import Title from './Title';

const Header = ({ onClose }: { onClose?: () => void }) => {
  const headerActionSize = useHeaderActionSize(true);
  const { t } = useTranslation('chat');
  const { skillId } = usePortalSkill();
  const navigate = useWorkspaceAwareNavigate();
  const clearPortalStack = useChatStore((s) => s.clearPortalStack);

  return (
    <PortalChromeHeader
      title={<Title />}
      rightExtra={
        <ActionIcon
          icon={Maximize2Icon}
          size={headerActionSize}
          title={t('internalLink.skill.open')}
          onClick={() => {
            navigate(`/skills/${skillId}`);
            clearPortalStack();
          }}
        />
      }
      onClose={onClose}
    />
  );
};

export default Header;
