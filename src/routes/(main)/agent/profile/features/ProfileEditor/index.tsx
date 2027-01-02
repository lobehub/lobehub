'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { PencilIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { createAgentIdentityModal } from '@/features/AgentIdentityModal';
import { AgentProfileArtwork, resolveArtworkStyle } from '@/features/AgentProfileArtwork';
import AgentProfileStats from '@/features/AgentProfileStats';
import AgentLobePet from '@/features/AgentSetting/AgentLobePet';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useGlobalStore } from '@/store/global';
import { globalGeneralSelectors } from '@/store/global/selectors';
import { isMobileSurface } from '@/utils/mobileSurface';

/**
 * Who the agent is, read-only: name, role, handle and description. Editing opens the
 * identity form in a modal, so the page reads as a profile rather than a settings form.
 */
const ProfileSummary = memo<{ agentId: string; canEdit: boolean }>(({ agentId, canEdit }) => {
  const { t } = useTranslation('setting');
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId), isEqual);
  const slug = useAgentStore(agentSelectors.getAgentSlugById(agentId));
  const name = meta.name?.trim() || meta.title?.trim() || t('settingAgent.identity.untitled');
  const role = meta.name?.trim() ? meta.title?.trim() : undefined;
  const subtitle = [role, slug && `@${slug}`].filter(Boolean).join(' · ');

  return (
    <Flexbox horizontal align={'flex-start'} gap={16} justify={'space-between'}>
      <Flexbox gap={6} style={{ minWidth: 0 }}>
        <Text ellipsis fontSize={24} weight={600}>
          {name}
        </Text>
        {subtitle && <Text type={'secondary'}>{subtitle}</Text>}
        <Text style={{ marginBlockStart: 6, whiteSpace: 'pre-wrap' }} type={'secondary'}>
          {meta.description?.trim() || t('settingAgent.profile.noDescription')}
        </Text>
      </Flexbox>
      {canEdit && (
        <Button
          icon={PencilIcon}
          style={{ flex: 'none' }}
          onClick={() => {
            createAgentIdentityModal(agentId);
          }}
        >
          {t('settingAgent.profile.edit')}
        </Button>
      )}
    </Flexbox>
  );
});

ProfileSummary.displayName = 'ProfileSummary';

/**
 * The Profile page: the agent's face — avatar and cover — who it is, and what it has done so
 * far (tokens, delivered tasks, task time, a year of activity). The identity is edited in a
 * modal. The instruction, what runs it and what it can use each have their own page.
 */
const ProfileEditor = memo(() => {
  const locale = useGlobalStore(globalGeneralSelectors.currentLanguage);
  const { allowed: canEdit } = usePermission('edit_own_content');
  const agentId = useAgentStore((s) => s.activeAgentId || '');
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId), isEqual);
  const config = useAgentStore(agentSelectors.getAgentConfigById(agentId), isEqual);
  /** Keeps the render-only fallback avatar out of generation references. */
  const artworkStyle = useAgentStore(
    (s) => agentSelectors.getAgentProfileById(agentId)(s)?.artworkStyle,
  );
  const storedAvatar = useAgentStore(agentSelectors.getAgentStoredAvatarById(agentId));
  const updateMetaById = useAgentStore((s) => s.updateAgentMetaById);
  const mobile = isMobileSurface();

  return (
    <Flexbox
      gap={32}
      paddingBlock={'0 48px'}
      // Clicking here must not pull focus into the prompt editor of the shared session.
      style={{ cursor: 'default' }}
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      {/* The cover spans the padding of the page by itself: on a phone more than that would push
          its buttons off the screen. */}
      <Flexbox style={mobile ? undefined : { marginInline: -16, width: 'calc(100% + 32px)' }}>
        <AgentProfileArtwork
          agentId={agentId}
          avatar={meta.avatar}
          background={meta.backgroundColor}
          canEdit={canEdit}
          characterStyle={resolveArtworkStyle(artworkStyle)}
          description={meta.description}
          inset={mobile ? '8px' : undefined}
          key={agentId}
          locale={locale}
          name={meta.name}
          storedAvatar={storedAvatar}
          systemRole={config?.systemRole}
          title={meta.title}
          onAvatarChange={(avatar) => {
            if (canEdit) void updateMetaById(agentId, { avatar });
          }}
          onBackgroundChange={(backgroundColor) => {
            if (canEdit) void updateMetaById(agentId, { backgroundColor });
          }}
        />
      </Flexbox>
      <Flexbox gap={24}>
        <ProfileSummary agentId={agentId} canEdit={canEdit} />
        <AgentLobePet agentId={agentId} canEdit={canEdit} />
        <AgentProfileStats agentId={agentId} />
      </Flexbox>
    </Flexbox>
  );
});

ProfileEditor.displayName = 'ProfileEditor';

export default ProfileEditor;
