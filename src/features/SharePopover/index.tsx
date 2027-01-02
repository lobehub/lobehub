'use client';

import {
  Button,
  Center,
  Checkbox,
  confirmModal,
  copyToClipboard,
  Flexbox,
  Icon,
  Input,
  Popover,
  type PopoverPlacement,
  Switch,
  Text,
  toast,
  usePopoverContext,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  GlobeIcon,
  ImageIcon,
  KeyRoundIcon,
  LockIcon,
  PaperclipIcon,
  WrenchIcon,
} from 'lucide-react';
import { type ReactNode, type RefObject } from 'react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ArticleSkeleton } from '@/components/Skeleton';
import { ICON_SIZE } from '@/const/iconSize';
import SocialShare from '@/features/SocialShare';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { useIsMobile } from '@/hooks/useIsMobile';
import { usePermission } from '@/hooks/usePermission';
import { useTopicSharePermission } from '@/hooks/useTopicSharePermission';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useDensityTokens } from '@/styles/density';

import { styles } from './style';
import { type ShareVisibility as Visibility, useTopicShare } from './useTopicShare';

const PRIVACY_WARNING_ITEMS = [
  { icon: WrenchIcon, labelKey: 'shareModal.popover.privacyWarning.items.toolCalls' },
  { icon: KeyRoundIcon, labelKey: 'shareModal.popover.privacyWarning.items.credentials' },
  { icon: ImageIcon, labelKey: 'shareModal.popover.privacyWarning.items.images' },
  { icon: PaperclipIcon, labelKey: 'shareModal.popover.privacyWarning.items.files' },
] as const;

interface SharePopoverContentProps {
  /** Owner of the topic — carries the agent-level topic-share policy. */
  agentId?: string;
  onOpenModal?: () => void;
  topicId?: string;
}

interface SharePanelProps extends SharePopoverContentProps {
  onClose: () => void;
  /** Shown to social posts when the chat store holds no row of the topic. */
  title?: string;
}

/** Link sharing, social posts and export of one topic, in whatever overlay hosts it. */
export const SharePanel = memo<SharePanelProps>((props) => {
  const { agentId, onClose, onOpenModal, title, topicId } = props;
  const { t } = useTranslation('chat');

  const [updating, setUpdating] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const appOrigin = useAppOrigin();
  const tokens = useDensityTokens();
  const { allowed: canShare, reason } = usePermission('edit_own_content');
  // Narrower than `canShare`: publishing a link may be reserved to the agent's
  // creator and workspace owners. Export and revoking stay open to everyone who
  // can reach this popover at all.
  const { allowed: canPublishLink, reason: publishRestrictedReason } =
    useTopicSharePermission(agentId);

  const chatActiveTopicId = useChatStore((s) => s.activeTopicId);
  const activeTopicId = topicId ?? chatActiveTopicId;
  const storedTitle = useChatStore((s) =>
    activeTopicId ? topicSelectors.getTopicById(activeTopicId)(s)?.title : undefined,
  );
  const topicTitle = storedTitle || title;
  const [hideTopicSharePrivacyWarning, updateSystemStatus] = useGlobalStore((s) => [
    systemStatusSelectors.systemStatus(s).hideTopicSharePrivacyWarning ?? false,
    s.updateSystemStatus,
  ]);

  const {
    error: loadError,
    isLoading,
    retry,
    setVisibility,
    shareInfo,
    visibility: currentVisibility,
  } = useTopicShare(activeTopicId, canShare);

  const shareUrl = shareInfo?.id ? `${appOrigin}/share/t/${shareInfo.id}` : '';

  const updateVisibility = useCallback(
    async (visibility: Visibility) => {
      if (!activeTopicId) return;

      setUpdating(true);
      try {
        const shareId = await setVisibility(visibility);
        // Auto-copy the share link the moment link sharing is enabled
        if (visibility === 'link' && shareId) {
          await copyToClipboard(`${appOrigin}/share/t/${shareId}`);
          toast.success(t('shareModal.copyLinkSuccess'));
        } else {
          toast.success(t('shareModal.link.visibilityUpdated'));
        }
      } catch {
        toast.error(t('shareModal.link.updateError'));
      } finally {
        setUpdating(false);
      }
    },
    [activeTopicId, appOrigin, setVisibility, t],
  );

  const handleVisibilityChange = useCallback(
    (visibility: Visibility) => {
      // The `link` option is already disabled in that case; this is the guard
      // that keeps a keyboard selection from racing past it.
      if (visibility === 'link' && !canPublishLink) return;

      // Show confirmation when changing from private to link (unless user has dismissed it)
      if (
        currentVisibility === 'private' &&
        visibility === 'link' &&
        !hideTopicSharePrivacyWarning
      ) {
        let doNotShowAgain = false;

        confirmModal({
          cancelText: t('cancel', { ns: 'common' }),
          content: (
            <Flexbox gap={16}>
              <Text>{t('shareModal.popover.privacyWarning.content')}</Text>
              <Flexbox gap={12} paddingBlock={8}>
                {PRIVACY_WARNING_ITEMS.map(({ icon: ItemIcon, labelKey }) => (
                  <Flexbox horizontal align="center" gap={8} key={labelKey}>
                    <ItemIcon size="1em" />
                    <Text>{t(labelKey)}</Text>
                  </Flexbox>
                ))}
              </Flexbox>
              <Text>{t('shareModal.popover.privacyWarning.note')}</Text>
              <Checkbox
                onChange={(v) => {
                  doNotShowAgain = v;
                }}
              >
                {t('shareModal.popover.privacyWarning.doNotShowAgain')}
              </Checkbox>
            </Flexbox>
          ),
          okText: t('shareModal.popover.privacyWarning.confirm'),
          onOk: () => {
            if (doNotShowAgain) {
              updateSystemStatus({ hideTopicSharePrivacyWarning: true });
            }
            updateVisibility(visibility);
          },
          title: t('shareModal.popover.privacyWarning.title'),
        });
      } else {
        updateVisibility(visibility);
      }
    },
    [
      canPublishLink,
      currentVisibility,
      hideTopicSharePrivacyWarning,
      t,
      updateSystemStatus,
      updateVisibility,
    ],
  );

  const handleCopyLink = useCallback(async () => {
    if (!shareUrl) return;
    await copyToClipboard(shareUrl);
    toast.success(t('shareModal.copyLinkSuccess'));
  }, [shareUrl, t]);

  const handleOpenModal = useCallback(() => {
    onClose();
    onOpenModal?.();
  }, [onClose, onOpenModal]);

  const handleRetry = useCallback(() => {
    void retry();
  }, [retry]);

  if (!canShare) {
    return (
      <Flexbox className={stylex.props(styles.container).className} gap={8}>
        <Text strong>{t('share', { ns: 'common' })}</Text>
        <Text type="secondary">{reason}</Text>
      </Flexbox>
    );
  }

  if (loadError) {
    return (
      <Flexbox className={stylex.props(styles.container).className} gap={8}>
        <Text strong>{t('share', { ns: 'common' })}</Text>
        <Text type="secondary">{t('shareModal.popover.loadError')}</Text>
        <Flexbox horizontal justify={'flex-end'}>
          <Button size="small" variant="ghost" onClick={handleRetry}>
            {t('retry', { ns: 'common' })}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  }

  // Without a share record the body still renders: visibility defaults to private.
  if (isLoading) {
    return (
      <Flexbox className={stylex.props(styles.container).className} gap={16}>
        <Text strong>{t('share', { ns: 'common' })}</Text>
        <ArticleSkeleton rows={2} />
      </Flexbox>
    );
  }

  const isLinkShared = currentVisibility === 'link';
  const linkRestricted = !canPublishLink && !isLinkShared;

  return (
    <Flexbox className={stylex.props(styles.panel).className} ref={containerRef}>
      <Flexbox className={stylex.props(styles.section).className} gap={tokens.spaceMd}>
        <Flexbox horizontal align={'center'} gap={tokens.spaceMd}>
          <Center
            className={stylex.props(styles.badge, isLinkShared && styles.badgeActive).className}
            flex={'none'}
          >
            <Icon icon={isLinkShared ? GlobeIcon : LockIcon} size={ICON_SIZE.md} />
          </Center>
          <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
            <Text
              strong
              fontSize={tokens.fontSize}
              lineHeight={`${tokens.lineHeight}px`}
              type={linkRestricted ? 'secondary' : undefined}
            >
              {t('shareModal.popover.linkShare')}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {isLinkShared ? t('shareModal.popover.linkOn') : t('shareModal.popover.linkOff')}
            </Text>
          </Flexbox>
          <Switch
            aria-label={t('shareModal.popover.linkShare')}
            checked={isLinkShared}
            disabled={updating || linkRestricted}
            loading={updating}
            onChange={(checked) => handleVisibilityChange(checked ? 'link' : 'private')}
          />
        </Flexbox>

        {linkRestricted && <div {...stylex.props(styles.notice)}>{publishRestrictedReason}</div>}

        {isLinkShared && shareUrl && (
          <Flexbox horizontal gap={6}>
            <Input
              readOnly
              aria-label={t('shareModal.link')}
              className={stylex.props(styles.url).className}
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button icon={CopyIcon} variant={'primary'} onClick={handleCopyLink}>
              {t('copy', { ns: 'common' })}
            </Button>
          </Flexbox>
        )}
      </Flexbox>

      <div {...stylex.props(styles.divider)} />

      {/* Posting needs a public link; the section stays disabled until there is one. */}
      <SocialShare
        className={stylex.props(styles.section).className}
        description={t('shareModal.social.description')}
        // The publish restriction is already explained above.
        disabledHint={linkRestricted ? undefined : t('shareModal.social.disabledHint')}
        shareUrl={isLinkShared ? shareUrl : undefined}
        title={topicTitle || t('shareModal.social.untitled')}
        onLeave={onClose}
      />

      <div {...stylex.props(styles.divider)} />

      <button type={'button'} onClick={handleOpenModal} {...stylex.props(styles.exportRow)}>
        <Icon className={stylex.props(styles.exportIcon).className} icon={DownloadIcon} />
        <span {...stylex.props(styles.exportLabel)}>{t('shareModal.popover.export')}</span>
        <span {...stylex.props(styles.exportHint)}>{t('shareModal.popover.exportFormats')}</span>
        <Icon className={stylex.props(styles.exportIcon).className} icon={ChevronRightIcon} />
      </button>
    </Flexbox>
  );
});

const SharePopoverContent = memo<SharePopoverContentProps>((props) => {
  const { close } = usePopoverContext();
  return <SharePanel {...props} onClose={close} />;
});

interface SharePopoverProps {
  /** Owner of the topic — carries the agent-level topic-share policy. */
  agentId?: string;
  /**
   * Positions the popover against this element instead of `children`, for a
   * popover opened programmatically (e.g. from a menu item) rather than by
   * pressing its own trigger. Focus returns here when it closes.
   */
  anchor?: RefObject<HTMLElement | null>;
  children?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  onOpenModal?: () => void;
  open?: boolean;
  placement?: PopoverPlacement;
  topicId?: string;
}

const SharePopover = memo<SharePopoverProps>(
  ({ agentId, anchor, children, onOpenChange, onOpenModal, open, placement, topicId }) => {
    const isMobile = useIsMobile();
    const positionerProps = useMemo(() => (anchor ? { anchor } : undefined), [anchor]);
    const popupProps = useMemo(() => (anchor ? { finalFocus: anchor } : undefined), [anchor]);

    return (
      <Popover
        arrow={false}
        open={open}
        placement={placement ?? (isMobile ? 'top' : 'bottomRight')}
        popupProps={popupProps}
        positionerProps={positionerProps}
        trigger={['click']}
        content={
          <SharePopoverContent agentId={agentId} topicId={topicId} onOpenModal={onOpenModal} />
        }
        styles={{
          content: {
            padding: 0,
            width: isMobile ? '100vw' : 366,
          },
        }}
        onOpenChange={onOpenChange}
      >
        {children}
      </Popover>
    );
  },
);

export { SharePopoverContent };

export default SharePopover;
