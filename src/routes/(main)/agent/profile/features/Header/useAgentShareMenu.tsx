import { createModal, type DropdownItem, Icon } from '@lobehub/ui';
import { Download, LinkIcon, MegaphoneIcon, UploadCloud } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { AGENTS_OFFICIAL_URL } from '@/const/url';
import SocialShare from '@/features/SocialShare';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import { useAgentMarketTags } from './useAgentMarketTags';

/**
 * The public link of an agent is its Community page. Only a published listing
 * has one: an unpublished, archived or deprecated listing would 404 for the
 * people the post reaches.
 */
export const getAgentPublicUrl = (
  marketIdentifier: string | undefined,
  status: string | null,
): string | undefined =>
  marketIdentifier && status === 'published'
    ? urlJoin(AGENTS_OFFICIAL_URL, marketIdentifier)
    : undefined;

interface AgentShareMenuParams {
  onExportMarkdown: () => void;
  /** Opens the share settings; absent when this account may not share the agent. */
  onOpenShare?: () => void;
  /** Absent for agents that cannot be listed on the Market. */
  publish?: { disabled: boolean; onClick: () => void };
}

/** Every way to hand the agent to someone else, for the one share button of the header. */
export const useAgentShareMenu = ({
  onExportMarkdown,
  onOpenShare,
  publish,
}: AgentShareMenuParams): DropdownItem[] => {
  const { t } = useTranslation(['setting', 'chat', 'agent']);
  const meta = useAgentStore(agentSelectors.currentAgentMeta);
  const { status } = useAgentMarketTags();
  const publicUrl = publish && getAgentPublicUrl(meta?.marketIdentifier, status);

  const openSocialShare = () => {
    const modal = createModal({
      content: (
        <SocialShare
          shareUrl={publicUrl}
          title={meta?.title || t('shareModal.social.agent.untitled', { ns: 'chat' })}
          description={
            meta?.description || t('shareModal.social.agent.description', { ns: 'chat' })
          }
          onLeave={() => modal.close()}
        />
      ),
      footer: null,
      maskClosable: true,
      width: 'min(92vw, 380px)',
    });
  };

  const outward: DropdownItem[] = [];
  if (onOpenShare)
    outward.push({
      icon: <Icon icon={LinkIcon} />,
      key: 'share',
      label: t('share.entry', { ns: 'agent' }),
      onClick: onOpenShare,
    });
  if (publish)
    outward.push({
      disabled: publish.disabled,
      icon: <Icon icon={UploadCloud} />,
      key: 'submit-to-market',
      label: t('marketSubmission.title'),
      onClick: publish.onClick,
    });
  // Posts the public Community page, so there is nothing to post before it is published.
  if (publicUrl)
    outward.push({
      icon: <Icon icon={MegaphoneIcon} />,
      key: 'social-share',
      label: t('shareModal.social.agent.entry', { ns: 'chat' }),
      onClick: openSocialShare,
    });

  return [
    ...outward,
    ...(outward.length > 0 ? [{ type: 'divider' as const }] : []),
    {
      icon: <Icon icon={Download} />,
      key: 'export-markdown',
      label: t('settingAgent.export.markdown'),
      onClick: onExportMarkdown,
    },
  ];
};
