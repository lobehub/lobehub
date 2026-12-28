'use client';

import { type LobehubSkillProviderType } from '@lobechat/const';
import {
  Avatar,
  Button,
  Button as LobeButton,
  confirmModal,
  cssVar,
  DropdownMenu,
  Flexbox,
  Icon,
  Tooltip,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import {
  KeyRound,
  MoreHorizontalIcon,
  RotateCcw,
  SquareArrowOutUpRight,
  Unplug,
} from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { createLobehubSkillDetailModal } from '@/features/SkillStore/SkillDetail';
import { usePermission } from '@/hooks/usePermission';
import { useToolStore } from '@/store/tool';
import { lobehubSkillStoreSelectors } from '@/store/tool/slices/lobehubSkillStore/selectors';
import { type LobehubSkillServer } from '@/store/tool/slices/lobehubSkillStore/types';
import { LobehubSkillStatus } from '@/store/tool/slices/lobehubSkillStore/types';
import { toConnectorActionError } from '@/utils/connectorActionError';

import { renderConnectorRowDescription } from './ConnectorRowFeedback';
import { isAuthorizedForScope, isSettledByConnection } from './connectorRowState';
import { RowAddAction, RowMoreMenu } from './RowActions';
import SkillListRow, {
  type CatalogConnectRow,
  ConnectedStatus,
  useSkillListVariant,
} from './SkillListRow';
import { styles } from './style';
import { useDisconnectAccountsNote } from './useDisconnectAccountsNote';
import { useLobehubSkillScope } from './useLobehubSkillScope';

const POLL_INTERVAL_MS = 1000;
const POLL_TIMEOUT_MS = 15_000;

interface LobehubSkillItemProps {
  catalogRow?: CatalogConnectRow;
  /** False where LobeHub connectors are off: the row only opens its page. Defaults to true. */
  connectable?: boolean;
  hideConnectedStatus?: boolean;
  isSelected?: boolean;
  onDelete?: () => void;
  onSelect?: () => void;
  /** The row opens `onSelect` before connecting too: it leads to a page, not an empty detail. */
  openWhenDisconnected?: boolean;
  provider: LobehubSkillProviderType;
  server?: LobehubSkillServer;
  showConnectLabel?: boolean;
  /** Replaces the provider's generic description on the row. */
  summary?: string;
}

const LobehubSkillItem = memo<LobehubSkillItemProps>(
  ({
    catalogRow,
    connectable = true,
    hideConnectedStatus,
    provider,
    server,
    isSelected,
    onSelect,
    onDelete,
    openWhenDisconnected,
    showConnectLabel,
    summary,
  }) => {
    const { t } = useTranslation('setting');
    const isPage = useSkillListVariant() === 'page';
    const { allowed: canCreate, reason: createReason } = usePermission('create_content');
    const { allowed: canEditContent, reason: editContentReason } =
      usePermission('edit_own_content');
    // A workspace's LobeHub Skill connection serves every member: only admins
    // may connect, replace or disconnect it. Members still read and use it.
    const scope = useLobehubSkillScope(server, provider.label);
    const canEdit = canEditContent && scope.canManage;
    const editReason = canEditContent ? scope.manageReason : editContentReason;
    const [isConnecting, setIsConnecting] = useState(false);
    const [isWaitingAuth, setIsWaitingAuth] = useState(false);

    const oauthWindowRef = useRef<Window | null>(null);
    const windowCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const checkStatus = useToolStore((s) => s.checkLobehubSkillStatus);
    const revokeConnect = useToolStore((s) => s.revokeLobehubSkill);
    const accountsNote = useDisconnectAccountsNote(provider.id);
    const getAuthorizeUrl = useToolStore((s) => s.getLobehubSkillAuthorizeUrl);
    const setActionError = useToolStore((s) => s.setLobehubSkillError);
    const actionError = useToolStore(lobehubSkillStoreSelectors.getServerError(provider.id));

    // The OAuth window is gone and the provider is still not connected: keep the
    // reason on the row, the user may not have noticed the popup failed.
    const reportIfNotConnected = useCallback(() => {
      const latest = lobehubSkillStoreSelectors.getServerByIdentifier(provider.id)(
        useToolStore.getState(),
      );
      if (!isAuthorizedForScope(latest)) {
        setActionError(provider.id, { action: 'connect', code: 'AUTH_INCOMPLETE' });
      }
    }, [provider.id, setActionError]);

    const cleanup = useCallback(() => {
      if (windowCheckIntervalRef.current) {
        clearInterval(windowCheckIntervalRef.current);
        windowCheckIntervalRef.current = null;
      }
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      if (pollTimeoutRef.current) {
        clearTimeout(pollTimeoutRef.current);
        pollTimeoutRef.current = null;
      }
      oauthWindowRef.current = null;
      setIsWaitingAuth(false);
    }, []);

    useEffect(() => {
      return () => {
        cleanup();
      };
    }, [cleanup]);

    // Done waiting once the row is connected by its own authorization. A row
    // that borrows a member's authorization is already connected, so replacing
    // it is done only when the reference is gone.
    const isAuthorized = isAuthorizedForScope(server);
    useEffect(() => {
      if (isAuthorized && isWaitingAuth) {
        cleanup();
      }
    }, [isAuthorized, isWaitingAuth, cleanup]);

    const startFallbackPolling = useCallback(() => {
      if (pollIntervalRef.current) return;

      pollIntervalRef.current = setInterval(async () => {
        try {
          await checkStatus(provider.id);
        } catch (error) {
          console.error('[LobehubSkill] Failed to check status:', error);
        }
      }, POLL_INTERVAL_MS);

      pollTimeoutRef.current = setTimeout(() => {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current);
          pollIntervalRef.current = null;
        }
        setIsWaitingAuth(false);
        reportIfNotConnected();
      }, POLL_TIMEOUT_MS);
    }, [checkStatus, provider.id, reportIfNotConnected]);

    const startWindowMonitor = useCallback(
      (oauthWindow: Window) => {
        windowCheckIntervalRef.current = setInterval(async () => {
          try {
            if (oauthWindow.closed) {
              if (windowCheckIntervalRef.current) {
                clearInterval(windowCheckIntervalRef.current);
                windowCheckIntervalRef.current = null;
              }
              oauthWindowRef.current = null;
              await checkStatus(provider.id);
              setIsWaitingAuth(false);
              reportIfNotConnected();
            }
          } catch {
            console.info(
              '[LobehubSkill] COOP blocked window.closed access, falling back to polling',
            );
            if (windowCheckIntervalRef.current) {
              clearInterval(windowCheckIntervalRef.current);
              windowCheckIntervalRef.current = null;
            }
            startFallbackPolling();
          }
        }, 500);
      },
      [checkStatus, provider.id, reportIfNotConnected, startFallbackPolling],
    );

    const openOAuthWindow = useCallback(
      (authorizeUrl: string) => {
        cleanup();
        setIsWaitingAuth(true);

        const oauthWindow = window.open(authorizeUrl, '_blank', 'width=600,height=700');
        if (oauthWindow) {
          oauthWindowRef.current = oauthWindow;
          startWindowMonitor(oauthWindow);
        } else {
          startFallbackPolling();
        }
      },
      [cleanup, startWindowMonitor, startFallbackPolling],
    );

    useEffect(() => {
      const handleMessage = async (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;

        if (
          event.data?.type === 'LOBEHUB_SKILL_AUTH_SUCCESS' &&
          event.data?.provider === provider.id
        ) {
          cleanup();
          await checkStatus(provider.id);
        }
      };

      window.addEventListener('message', handleMessage);
      return () => window.removeEventListener('message', handleMessage);
    }, [provider.id, cleanup, checkStatus]);

    const handleConnect = async () => {
      if (!canCreate || !canEdit) return;
      // A borrowed personal authorization is replaced by authorizing the
      // workspace itself; any other connected row has nothing to connect.
      if (server?.isConnected && !server.reference) return;

      setIsConnecting(true);
      setActionError(provider.id, undefined);
      try {
        // Skip redirectUri on desktop (app:// protocol) since the system browser can't navigate to it
        const redirectUri = window.location.protocol.startsWith('http')
          ? `${window.location.origin}/oauth/callback/success?provider=${encodeURIComponent(provider.id)}`
          : undefined;
        const { authorizeUrl } = await getAuthorizeUrl(provider.id, { redirectUri });
        openOAuthWindow(authorizeUrl);
      } catch (error) {
        console.error('[LobehubSkill] Failed to get authorize URL:', error);
        setActionError(provider.id, toConnectorActionError('connect', error));
      } finally {
        setIsConnecting(false);
      }
    };

    const handleDisconnect = () => {
      if (!canEdit) return;
      const disconnectNotes = [accountsNote, scope.disconnectNote].filter((note) => !!note);
      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: disconnectNotes.length ? (
          <Flexbox gap={8}>
            {disconnectNotes.map((note) => (
              <span key={note}>{note}</span>
            ))}
            <span>{t('tools.lobehubSkill.disconnectConfirm.desc', { name: provider.label })}</span>
          </Flexbox>
        ) : (
          t('tools.lobehubSkill.disconnectConfirm.desc', { name: provider.label })
        ),
        okButtonProps: { danger: true },
        okText: t('tools.lobehubSkill.disconnect'),
        onOk: async () => {
          if (server) {
            await revokeConnect(server.identifier);
          } else if (isSelected) {
            onDelete?.();
          }
        },
        title: t('tools.lobehubSkill.disconnectConfirm.title', { name: provider.label }),
      });
    };

    const renderIcon = () => {
      const { icon, label } = provider;
      if (typeof icon === 'string') {
        return <Avatar alt={label} avatar={icon} size={16} />;
      }
      return <Icon fill={cssVar.colorText} icon={icon} size={ICON_SIZE.md} />;
    };

    const renderStatus = () => {
      if (!server) {
        return (
          <span {...stylex.props(styles.disconnected)}>
            {t('tools.lobehubSkill.disconnected', { defaultValue: 'Disconnected' })}
          </span>
        );
      }

      switch (server.status) {
        case LobehubSkillStatus.CONNECTED: {
          return (
            <span {...stylex.props(styles.connected)}>
              {t('tools.lobehubSkill.connected', { defaultValue: 'Connected' })}
            </span>
          );
        }
        case LobehubSkillStatus.ERROR: {
          return <span {...stylex.props(styles.error)}>{t('tools.lobehubSkill.error')}</span>;
        }
        default: {
          return (
            <span {...stylex.props(styles.disconnected)}>
              {t('tools.lobehubSkill.disconnected', { defaultValue: 'Disconnected' })}
            </span>
          );
        }
      }
    };

    // The workspace uses a member's personal authorization: an admin replaces it
    // with the workspace's own by authorizing it.
    const replaceItems = server?.reference
      ? [
          {
            disabled: !canCreate || !canEdit,
            icon: <Icon icon={KeyRound} />,
            key: 'replace',
            label: t('tools.lobehubSkill.reference.replace'),
            onClick: handleConnect,
          },
        ]
      : [];

    const renderAction = () => {
      if (isConnecting || isWaitingAuth) {
        return (
          <Button disabled loading>
            {t('tools.lobehubSkill.connect')}
          </Button>
        );
      }

      if (!server || server.status !== LobehubSkillStatus.CONNECTED) {
        return (
          <Tooltip title={!canCreate ? createReason : editReason}>
            <Button
              disabled={!canCreate || !canEdit}
              icon={<Icon icon={SquareArrowOutUpRight} />}
              onClick={handleConnect}
            >
              {t('tools.lobehubSkill.connect')}
            </Button>
          </Tooltip>
        );
      }

      return (
        <DropdownMenu
          placement="bottomRight"
          items={[
            ...replaceItems,
            {
              disabled: !canEdit,
              icon: <Icon icon={Unplug} />,
              key: 'disconnect',
              label: t('tools.lobehubSkill.disconnect', { defaultValue: 'Disconnect' }),
              onClick: handleDisconnect,
            },
          ]}
        >
          <Tooltip title={editReason}>
            <LobeButton disabled={!canEdit} icon={MoreHorizontalIcon} />
          </Tooltip>
        </DropdownMenu>
      );
    };

    const isConnected = server?.status === LobehubSkillStatus.CONNECTED;
    const description =
      renderConnectorRowDescription({ error: actionError, name: provider.label }) ??
      (isConnected && scope.referenceNote ? (
        <span {...stylex.props(styles.disconnected)}>{scope.referenceNote}</span>
      ) : undefined);

    // Becoming connected settles an earlier connect failure; a failed disconnect
    // leaves the row connected on purpose, so its reason stays.
    const hasStaleConnectError = isSettledByConnection(isConnected, actionError);
    useEffect(() => {
      if (hasStaleConnectError) setActionError(provider.id, undefined);
    }, [hasStaleConnectError, provider.id, setActionError]);

    // Compact connect/status control for the left-list (NavItem) row. Mirrors the
    // ChatInput skills dropdown UX: connected → green check; otherwise a Connect
    // button that opens the OAuth flow inline, so users can tell what is connected
    // and aren't left staring at a blank detail panel wondering if it's a bug.
    const renderPageExtra = () => {
      if (!isConnected && !connectable) return null;
      const needsAuth = server?.status === LobehubSkillStatus.ERROR;
      if (isConnected)
        return (
          <RowMoreMenu
            items={[
              ...replaceItems,
              {
                danger: true,
                disabled: !canEdit,
                icon: <Icon icon={Unplug} />,
                key: 'disconnect',
                label: t('tools.lobehubSkill.disconnect', { defaultValue: 'Disconnect' }),
                onClick: handleDisconnect,
              },
            ]}
            onOpenDetail={onSelect}
          />
        );
      const action = t(needsAuth ? 'tools.composio.reauthorize' : 'connectorMarket.action.connect');
      return (
        <RowAddAction
          disabled={!canCreate || !canEdit}
          disabledReason={!canCreate ? createReason : editReason}
          icon={needsAuth ? RotateCcw : undefined}
          loading={isConnecting || isWaitingAuth}
          showLabel={showConnectLabel}
          label={
            catalogRow
              ? t('catalog.rowAction', { ns: 'discover', action, name: catalogRow.title })
              : action
          }
          onClick={handleConnect}
        />
      );
    };

    const renderNavExtra = () => {
      if (isPage) return renderPageExtra();
      if (!isConnected && !connectable) return null;
      if (isConnecting || isWaitingAuth) {
        return <Button disabled loading size="small" variant="ghost" />;
      }
      if (isConnected) {
        if (hideConnectedStatus) return null;
        return (
          <ConnectedStatus
            label={t('tools.lobehubSkill.connected', { defaultValue: 'Connected' })}
          />
        );
      }
      return (
        <Tooltip title={!canCreate ? createReason : editReason}>
          <Button
            disabled={!canCreate || !canEdit}
            icon={<Icon icon={SquareArrowOutUpRight} />}
            size="small"
            variant={'ghost'}
            onClick={handleConnect}
          >
            {t('tools.lobehubSkill.connect')}
          </Button>
        </Tooltip>
      );
    };

    if (catalogRow)
      return <SkillListRow {...catalogRow} description={description} extra={renderPageExtra()} />;

    if (onSelect) {
      const renderNavIcon = () => {
        const { icon, label } = provider;
        if (typeof icon === 'string')
          return <Avatar alt={label} avatar={icon} size={isPage ? 20 : 18} />;
        return (
          <Icon fill={cssVar.colorText} icon={icon} size={isPage ? ICON_SIZE.xl : ICON_SIZE.lg} />
        );
      };
      return (
        <SkillListRow
          active={isSelected}
          description={description}
          extra={renderNavExtra()}
          icon={renderNavIcon}
          title={provider.label}
          titleColor={!isConnected ? cssVar.colorTextDescription : undefined}
          // Only connected connectors open the detail panel. When disconnected,
          // the row is inert and the only affordance is the inline Connect button —
          // otherwise clicking opens a blank detail panel that reads as a bug.
          // `openWhenDisconnected` is for a connector whose detail has content anyway.
          summary={
            summary ??
            t(`tools.lobehubSkill.providers.${provider.id}.description`, {
              defaultValue: provider.description,
            })
          }
          onClick={isConnected || openWhenDisconnected ? onSelect : undefined}
        />
      );
    }

    return (
      <>
        <Flexbox
          horizontal
          align="center"
          className={stylex.props(styles.container).className}
          gap={8}
          justify="space-between"
          style={
            isSelected ? { background: 'var(--lobe-color-primary-bg)', borderRadius: 6 } : undefined
          }
        >
          <Flexbox horizontal align="center" gap={8} style={{ flex: 1, overflow: 'hidden' }}>
            <Flexbox
              horizontal
              align="center"
              gap={8}
              style={{ cursor: 'pointer' }}
              onClick={() => createLobehubSkillDetailModal({ identifier: provider.id })}
            >
              <div {...stylex.props(styles.icon, !isConnected && styles.disconnectedIcon)}>
                {renderIcon()}
              </div>
              <span {...stylex.props(styles.title, !isConnected && styles.disconnectedTitle)}>
                {provider.label}
              </span>
            </Flexbox>
            {!isConnected && renderStatus()}
          </Flexbox>
          <Flexbox horizontal align="center" gap={8}>
            {isConnected && renderStatus()}
            {renderAction()}
          </Flexbox>
        </Flexbox>
        {description}
      </>
    );
  },
);

LobehubSkillItem.displayName = 'LobehubSkillItem';

export default LobehubSkillItem;
