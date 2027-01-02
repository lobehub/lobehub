'use client';

import { isDesktop } from '@lobechat/const';
import { RENDERER_HANDLED_LINK_ATTR } from '@lobechat/desktop-bridge';
import { ActionIcon, Icon } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  BadgeCheckIcon,
  BotIcon,
  CheckCircleIcon,
  CheckSquareIcon,
  DraftingCompassIcon,
  ExternalLinkIcon,
  FileTextIcon,
  TargetIcon,
} from 'lucide-react';
import type { MouseEvent } from 'react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { getActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useWorkspaces } from '@/business/client/hooks/useWorkspaces';
import { openArtboard } from '@/features/Artboard/openArtboard';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { shouldHardNavigateToWorkbench } from '@/libs/next/workbenchNavigation';
import { useAgentStore } from '@/store/agent';
import {
  agentDocumentActions,
  agentDocumentSelectors,
  useAgentDocumentStore,
} from '@/store/agentDocument';
import { useChatStore } from '@/store/chat';
import { openTrustedExternalUrl } from '@/utils/openTrustedExternalUrl';

import { useEntityLinkHostDismiss, useEntityLinkPortal } from '../host';
import { type InternalLinkReference, isBareLinkLabel, isEntityIdLabel } from '../internalLink';
import { InternalEntityPreview } from './InternalEntityPreview';
import { skillChipProps } from './skillChip';
import { useAcceptanceBrowserUrl } from './useAcceptanceBrowserUrl';
import { useEntityPreview } from './useEntityPreview';

const styles = stylex.create({
  browser: {
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorText },
    transition: 'color 0.15s',
  },
  icon: {
    marginInlineEnd: '4px',
    color: cssVar.colorTextSecondary,
    verticalAlign: '-0.15em',
  },
  link: {
    // Keep the label on the surrounding text baseline instead of the icon's flex baseline.
    display: 'inline',
    color: {
      'default': `${cssVar.colorText} !important`,
      ':hover': `${cssVar.colorText} !important`,
    },
    // Tertiary, not colorBorder: on a dark background colorBorder sits so
    // close to the bubble that the underline vanishes and the link reads as
    // plain text — findability is the underline's whole job here.
    textDecorationColor: {
      'default': cssVar.colorTextTertiary,
      ':hover': cssVar.colorTextSecondary,
    },
    textDecorationLine: 'underline',
    textDecorationThickness: '1px',
    textUnderlineOffset: '3px',
    transition: 'color 0.15s, text-decoration-color 0.15s',
    borderRadius: { 'default': null, ':focus-visible': '2px' },
    outline: { 'default': null, ':focus-visible': `2px solid ${cssVar.colorPrimaryBorder}` },
    outlineOffset: { 'default': null, ':focus-visible': '2px' },
  },
  wrapper: {
    display: 'inline-flex',
    gap: '2px',
    alignItems: 'center',
  },
});

const ENTITY_ICONS = {
  acceptance: BadgeCheckIcon,
  agent: BotIcon,
  artboard: DraftingCompassIcon,
  document: FileTextIcon,
  goal: TargetIcon,
  skill: SkillsIcon,
  task: CheckSquareIcon,
  verify: CheckCircleIcon,
} as const;

interface InternalEntityLinkProps {
  href: string;
  label: string;
  reference: InternalLinkReference;
}

export const InternalEntityLink = memo<InternalEntityLinkProps>(({ href, label, reference }) => {
  const { t: tVerify } = useTranslation('verify');
  const navigate = useWorkspaceAwareNavigate();
  const activeAgentId = useAgentStore((s) => s.activeAgentId);
  const portalAvailable = useEntityLinkPortal(reference.type);
  const dismissHost = useEntityLinkHostDismiss();
  const workspaces = useWorkspaces();
  const [
    openAcceptance,
    openAgentDetail,
    openDocument,
    openGoal,
    openSkillDetail,
    openTaskDetail,
    openVerifyReport,
  ] = useChatStore((s) => [
    s.openAcceptance,
    s.openAgentDetail,
    s.openDocument,
    s.openGoal,
    s.openSkillDetail,
    s.openTaskDetail,
    s.openVerifyReport,
  ]);
  // A pasted URL says nothing about what it points to, so resolve the entity's
  // own title and show that instead — the same preview replica the hover card
  // reads, so the eager fetch also makes the card instant, and a reload paints
  // the remembered title instead of flashing the URL first.
  // Bare links are sparse in real messages, which is why prefetching the full
  // preview beats a dedicated title read. Cross-workspace links are skipped:
  // the ambient client resolves against the ACTIVE scope, where a
  // workspace-unique id like T-198 can name a different entity entirely.
  // Authored link text is never replaced; a failed read just leaves the URL.
  const shouldResolveTitle =
    reference.type !== 'route' &&
    !reference.workspaceSlug &&
    (isBareLinkLabel(label, href) || isEntityIdLabel(label, reference));
  const { title: entityTitle } = useEntityPreview(reference, shouldResolveTitle);
  const displayLabel = (shouldResolveTitle && entityTitle) || label;
  // A click on the link opens the acceptance in the side panel, which another
  // surface (a session overlay) can cover; this one-click way out to the full
  // browser page needs no hover on the preview first. Mobile opens it in a
  // modal on top of everything, and a small icon right beside the link would
  // be a mis-tap target there, so the action stays off the mobile build.
  const isMobile = typeof __MOBILE__ !== 'undefined' && __MOBILE__;
  const acceptanceBrowserUrl = useAcceptanceBrowserUrl(reference);
  const browserUrl = isMobile ? undefined : acceptanceBrowserUrl;

  const linkedAgentId = reference.type === 'document' ? reference.agentId : undefined;
  const shouldResolveAgentDocument = !!linkedAgentId && linkedAgentId === activeAgentId;
  // Shares the agent's document-list replica with the documents panel, so the
  // row id is usually known (or persisted) before the click; a click that beats
  // the first sync resolves the list on demand.
  const resolvedAgentId = shouldResolveAgentDocument ? linkedAgentId : undefined;
  agentDocumentActions.useFetchDocumentList(resolvedAgentId);
  const agentDocuments = useAgentDocumentStore(
    agentDocumentSelectors.getDocumentList(resolvedAgentId),
  );

  const handleClick = useCallback(
    async (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0) return;

      // On the web a modifier-click means "open in a new tab", so let the browser
      // handle it. Desktop has no tabs: falling through would hand the OS an
      // `app://renderer/...` URL, which silently opens nothing.
      const modifierClick = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
      if (!isDesktop && modifierClick) return;

      event.preventDefault();

      if (
        (reference.type === 'acceptance' ||
          reference.type === 'document' ||
          reference.type === 'verify') &&
        shouldHardNavigateToWorkbench(reference.pathname)
      ) {
        // A workspace-prefixed path is already scoped; an unprefixed one (or one
        // whose active slug was normalized away) is scoped like `navigate` does.
        window.location.assign(
          reference.workspaceSlug
            ? reference.pathname
            : buildWorkspaceAwarePath(reference.pathname, getActiveWorkspaceSlug()),
        );
        return;
      }

      // A task in another workspace still opens beside the conversation: the
      // panel reads it through that workspace's scope (read-only) instead of
      // switching the whole page into it.
      if (reference.type === 'task' && reference.workspaceSlug && portalAvailable) {
        const workspace = workspaces.find((item) => item.slug === reference.workspaceSlug);
        if (workspace) {
          openTaskDetail(reference.taskId, { id: workspace.id, slug: workspace.slug });
          return;
        }
      }

      // Portal-backed entities (verify / acceptance) open in-context regardless
      // of workspace scope — their reads are id-addressed and scope-independent.
      if (
        'workspaceSlug' in reference &&
        reference.workspaceSlug &&
        reference.type !== 'verify' &&
        reference.type !== 'acceptance'
      ) {
        navigate(reference.pathname, { escape: true });
        return;
      }

      if (
        reference.type === 'document' &&
        reference.agentId &&
        reference.agentId !== activeAgentId
      ) {
        navigate(reference.pathname, { escape: true });
        return;
      }

      // The mobile portal is a modal over the chat, too cramped to read or edit
      // a page, a board or a skill's files in — open the standalone route
      // instead, so back returns here.
      if (
        (reference.type === 'document' ||
          reference.type === 'artboard' ||
          reference.type === 'skill') &&
        typeof __MOBILE__ !== 'undefined' &&
        __MOBILE__
      ) {
        navigate(reference.pathname);
        return;
      }

      // A surface with no portal panel cannot show the detail beside its
      // content: `open*` would set state nothing renders, leaving a click that
      // does nothing. The entity's own route is the destination that works
      // there — never a new browser tab for our own content.
      if (!portalAvailable) {
        // Electron registers no standalone acceptance route, so navigating
        // there lands on a dead destination. An overlay over a portal-capable
        // page can close and let that page's panel show the report instead.
        if (isDesktop && reference.type === 'acceptance' && dismissHost) {
          dismissHost();
          openAcceptance(reference.acceptanceId);
          return;
        }
        navigate(reference.pathname);
        return;
      }

      switch (reference.type) {
        case 'acceptance': {
          // The conversation is the working surface — the acceptance opens
          // beside it in the portal, same as a verify report, never a
          // full-page navigation away from the chat.
          openAcceptance(reference.acceptanceId);
          break;
        }
        case 'agent': {
          openAgentDetail(reference.agentId);
          break;
        }
        case 'artboard': {
          // Its own conversation docks it in the working sidebar; anywhere else
          // with a side panel shows it there instead of leaving the chat.
          void openArtboard(reference.artboardId, { boardId: reference.boardId, portal: true });
          break;
        }
        case 'goal': {
          openGoal(reference.goalId);
          break;
        }
        case 'document': {
          const documents = shouldResolveAgentDocument
            ? (agentDocuments ??
              (await agentDocumentActions.fetchDocumentList(linkedAgentId!).catch(() => undefined)))
            : undefined;
          const agentDocumentId = documents?.find(
            (document) => document.documentId === reference.documentId,
          )?.id;

          openDocument(reference.documentId, agentDocumentId);
          break;
        }
        case 'skill': {
          openSkillDetail(reference.skillId, reference.agentId);
          break;
        }
        case 'task': {
          openTaskDetail(reference.taskId);
          break;
        }
        case 'verify': {
          openVerifyReport(reference.runId);
          break;
        }
        case 'route': {
          navigate(reference.pathname);
          break;
        }
      }
    },
    [
      activeAgentId,
      agentDocuments,
      dismissHost,
      navigate,
      openAcceptance,
      openAgentDetail,
      openDocument,
      openGoal,
      openSkillDetail,
      openTaskDetail,
      openVerifyReport,
      portalAvailable,
      reference,
      linkedAgentId,
      shouldResolveAgentDocument,
      workspaces,
    ],
  );

  const isSkill = reference.type === 'skill';
  const icon = reference.type === 'route' ? undefined : ENTITY_ICONS[reference.type];

  const link = (
    <a
      {...{ [RENDERER_HANDLED_LINK_ATTR]: 'true' }}
      className={isSkill ? skillChipProps.root.className : stylex.props(styles.link).className}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
      onClick={handleClick}
    >
      {icon && (
        <Icon
          className={isSkill ? skillChipProps.icon.className : stylex.props(styles.icon).className}
          icon={icon}
        />
      )}
      {isSkill ? <span {...skillChipProps.label}>{displayLabel}</span> : displayLabel}
    </a>
  );

  const preview =
    reference.type === 'route' || reference.type === 'artboard' || reference.workspaceSlug ? (
      link
    ) : (
      <InternalEntityPreview fallbackTitle={displayLabel} reference={reference}>
        {link}
      </InternalEntityPreview>
    );

  if (!browserUrl) return preview;

  return (
    <span {...stylex.props(styles.wrapper)}>
      {preview}
      {/* Outside the anchor, like the side-browser action: the desktop preload
          claims clicks via `closest('a')`, so a nested button would never fire. */}
      <ActionIcon
        data-acceptance-browser
        aria-label={tVerify('report.actions.openInBrowser')}
        className={stylex.props(styles.browser).className}
        icon={ExternalLinkIcon}
        size={'small'}
        title={tVerify('report.actions.openInBrowser')}
        onClick={() => openTrustedExternalUrl(browserUrl)}
      />
    </span>
  );
});

InternalEntityLink.displayName = 'InternalEntityLink';
