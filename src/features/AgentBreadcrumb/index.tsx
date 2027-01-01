'use client';

import { agentDisplayName } from '@lobechat/types';
// oxlint-disable-next-line stylex-migration/no-emotion-styles -- anchors inside caller-supplied title / extraItems nodes (GoalDetailPage passes a Link) get no className
import { Breadcrumb, createStaticStyles, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { isMobileSurface } from '@/utils/mobileSurface';

import { useAgentRoutePath } from './useAgentRoutePath';

const styles = stylex.create({
  link: {
    alignItems: 'center',
    display: 'flex',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  breadcrumb: css`
    a {
      display: flex;
      align-items: center;
    }
  `,
}));

interface AgentBreadcrumbProps {
  agentId: string;
  /** Additional breadcrumb items appended after the current section. */
  extraItems?: ReactNode[];
  /**
   * The current section under the agent, e.g. 话题 / 助理档案 / 用量与成本.
   * Omit it where the page already names its own section, as the profile group
   * does with its page heading.
   */
  title?: ReactNode;
}

/**
 * Breadcrumb for pages that live under an agent: `<AgentName> › <Section>`.
 * The agent name links back to the agent home; the section is the current page.
 *
 * A name with no section after it renders only where the sidebar is not already
 * showing that name: on mobile, or while the sidebar is collapsed.
 */
const AgentBreadcrumb = memo<AgentBreadcrumbProps>(({ agentId, extraItems, title }) => {
  const { t } = useTranslation(['chat', 'common']);
  const buildAgentPath = useAgentRoutePath(agentId);
  const agentTitle = useAgentStore((s) =>
    agentDisplayName(agentSelectors.getAgentMetaById(agentId)(s)),
  );
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);
  const isInbox = !!inboxAgentId && agentId === inboxAgentId;
  const displayTitle = isInbox
    ? agentTitle || t('inbox.title', { ns: 'chat' })
    : agentTitle || t('defaultSession', { ns: 'common' });
  const agentHomePath = buildAgentPath();
  const isSidebarOpen = useGlobalStore(systemStatusSelectors.showLeftPanel);
  const hasSection = (title !== undefined && title !== null) || !!extraItems?.length;

  if (!hasSection && isSidebarOpen && !isMobileSurface()) return null;

  return (
    <Breadcrumb
      className={fallback.breadcrumb}
      separator={<Icon icon={ChevronRight} />}
      items={[
        {
          title: (
            <Link {...stylex.props(styles.link)} to={agentHomePath}>
              {/* Viewport-capped so the section crumb keeps its line on a phone. */}
              <Text
                ellipsis
                as={'span'}
                color={'inherit'}
                style={{ maxWidth: 'min(200px, 30vw)' }}
                weight={500}
              >
                {displayTitle}
              </Text>
            </Link>
          ),
        },
        ...(title === undefined || title === null
          ? []
          : [
              {
                title: (
                  <Text as={'span'} color={'inherit'} style={{ whiteSpace: 'nowrap' }} weight={500}>
                    {title}
                  </Text>
                ),
              },
            ]),
        ...(extraItems ?? []).map((item, index) => ({
          key: `extra-${index}`,
          title: (
            <Text as={'span'} color={'inherit'} weight={500}>
              {item}
            </Text>
          ),
        })),
      ]}
    />
  );
});

AgentBreadcrumb.displayName = 'AgentBreadcrumb';

export default AgentBreadcrumb;
