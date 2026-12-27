'use client';

import { AGENT_PROFILE_URL } from '@lobechat/const';
import { isPlatformAgentSlug } from '@lobechat/types';
import { Alert, Button, Flexbox, Markdown, Text } from '@lobehub/ui';
import { CopyIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { useHomeStore } from '@/store/home';

import EditorCanvas from '../EditorCanvas';

/**
 * A platform agent's instruction belongs to the platform and follows its
 * updates, so it is shown read-only; duplicating the agent gives an ordinary,
 * editable copy that no longer follows them.
 */
const PlatformInstruction = memo<{ agentId: string; systemRole?: string }>(
  ({ agentId, systemRole }) => {
    const { t } = useTranslation('setting');
    const { allowed: canCreate } = usePermission('create_content');
    const duplicateAgent = useHomeStore((s) => s.duplicateAgent);
    const navigate = useWorkspaceAwareNavigate();
    const [pending, setPending] = useState(false);

    const duplicate = async () => {
      setPending(true);
      try {
        const newId = await duplicateAgent(agentId);
        if (newId) navigate(AGENT_PROFILE_URL(newId));
      } finally {
        setPending(false);
      }
    };

    return (
      <Flexbox gap={16}>
        <Alert
          showIcon
          description={t('settingAgent.instruction.platform.description')}
          title={t('settingAgent.instruction.platform.title')}
          type={'info'}
          action={
            <Button
              disabled={!canCreate}
              icon={CopyIcon}
              loading={pending}
              size={'small'}
              onClick={duplicate}
            >
              {t('settingAgent.instruction.platform.duplicate')}
            </Button>
          }
        />
        <Markdown variant={'chat'}>{systemRole ?? ''}</Markdown>
      </Flexbox>
    );
  },
);

PlatformInstruction.displayName = 'PlatformInstruction';

/**
 * The Instruction page: the agent's core prompt, on a page of its own. A heterogeneous agent
 * runs an external CLI with its own system prompt; the sidebar offers this page only for one
 * that appends the core prompt to it (Claude Code, `usesHeterogeneousAgentSystemRole`), rather
 * than showing a control that looks effective but isn't.
 */
const InstructionEditor = memo(() => {
  const { t } = useTranslation('setting');
  const agentId = useAgentStore((s) => s.activeAgentId);
  const slug = useAgentStore((s) => (agentId ? s.agentMap[agentId]?.slug : undefined));
  const systemRole = useAgentStore((s) => (agentId ? s.agentMap[agentId]?.systemRole : undefined));

  const title = (
    <Text fontSize={24} weight={600}>
      {t('settingAgent.instruction.title')}
    </Text>
  );

  if (agentId && isPlatformAgentSlug(slug))
    return (
      <Flexbox gap={16} paddingBlock={'8px 48px'}>
        {title}
        <PlatformInstruction agentId={agentId} systemRole={systemRole ?? undefined} />
      </Flexbox>
    );

  return (
    <Flexbox paddingBlock={'8px 48px'}>
      <EditorCanvas
        description={<Text type={'secondary'}>{t('settingAgent.instruction.description')}</Text>}
        title={title}
      />
    </Flexbox>
  );
});

InstructionEditor.displayName = 'InstructionEditor';

export default InstructionEditor;
