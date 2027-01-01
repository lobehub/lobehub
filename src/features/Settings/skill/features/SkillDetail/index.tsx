'use client';

import { getLobehubSkillProviderById, hasCallableMcpEndpoint } from '@lobechat/const';
import { agentDisplayName, type ConnectorVisibility } from '@lobechat/types';
import {
  Avatar,
  Button,
  confirmModal,
  Flexbox,
  Markdown,
  Skeleton,
  toast,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { KeyRound, SquareArrowOutUpRight, Trash2, Unplug, Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import AsyncBoundary from '@/components/AsyncBoundary';
import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import { ConnectorDetail, CustomConnectorModal } from '@/features/Connectors';
import { asLegacyMigrationPlugin } from '@/features/Connectors/legacyMigrationPlugin';
import { type ConnectorPageId, hasConnectorPage } from '@/features/Integrations/connectorPage';
import { useSkillConnect } from '@/features/SkillStore/SkillList/LobeHub/useSkillConnect';
import { usePermission } from '@/hooks/usePermission';
import { useResourceManageable } from '@/hooks/useResourceManageable';
import { useToolStore } from '@/store/tool';
import { agentSkillsSelectors, lobehubSkillStoreSelectors } from '@/store/tool/selectors';
import { loadBuiltinSkill } from '@/store/tool/slices/builtin/loadBuiltinSkills';
import { connectorSelectors } from '@/store/tool/slices/connector';
import { pluginSelectors } from '@/store/tool/slices/plugin/selectors';
import { densityTokens } from '@/styles/density.stylex';

import LobehubSkillAccounts from '../LobehubSkillAccounts';
import { useDisconnectAccountsNote } from '../useDisconnectAccountsNote';
import { useLobehubSkillScope } from '../useLobehubSkillScope';
import { getLocalizedBuiltinSkillDetail, getNoPermissionsTitle } from './localization';

const AgentSkillDetail = lazy(() => import('@/features/AgentSkillDetail'));
// Lazy so `SkillDetail`'s static import graph stays free of the agent-navigation
// chain (`useNavigateToAgent` → chat store); only agent connectors need it.
const AgentConnectorUsage = lazy(() => import('../AgentConnectorUsage'));
const ConnectorGate = lazy(() => import('@/features/Integrations/ConnectorGate'));
const ConnectorPageContent = lazy(() => import('@/features/Integrations/ConnectorPageContent'));

export type ToolDetailType =
  | 'agent-connector'
  | 'agent-skill'
  | 'builtin'
  | 'builtin-skill'
  | 'lobehub-connector'
  | 'mcp-connector'
  | 'plugin';

const styles = stylex.create({
  description: {
    marginBlockStart: '8px',
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
  },
  header: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingBlockStart: '20px',
    paddingBlockEnd: densityTokens['--lobe-density-card-padding'],
    paddingInline: '24px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  name: {
    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    fontWeight: 600,
    color: cssVar.colorText,
  },
  noPermissions: {
    padding: '24px',
    fontSize: densityTokens['--lobe-density-font-size'],
    color: cssVar.colorTextTertiary,
  },
  noPermissionsHeader: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBlockEnd: '8px',
  },
  noPermissionsTitle: {
    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    fontWeight: 600,
    color: cssVar.colorText,
  },
});

interface SkillDetailProps {
  identifier: string;
  onDelete?: () => void;
  type: ToolDetailType;
  /** The workspace connector tab the row was opened from. */
  visibility?: ConnectorVisibility;
}

/**
 * Tooltip wrapper for the manage gate. Disabled native buttons swallow hover
 * events, so the tooltip needs an enabled wrapper element to anchor on; when
 * there is no gate message, render children untouched.
 */
const ManageTooltip = ({ children, title }: { children: ReactNode; title?: string }) =>
  title ? (
    <Tooltip title={title}>
      <span style={{ display: 'inline-flex' }}>{children}</span>
    </Tooltip>
  ) : (
    children
  );

interface LobehubConnectorActionProps {
  identifier: string;
  label: string;
  onDisconnected?: () => void;
}

const LobehubConnectorAction = memo<LobehubConnectorActionProps>(
  ({ identifier, label, onDisconnected }) => {
    const { t } = useTranslation('setting');
    const { allowed: canCreate } = usePermission('create_content');
    const { allowed: canEditContent } = usePermission('edit_own_content');
    const { handleConnect, handleDisconnect, isConnected, isConnecting } = useSkillConnect({
      identifier,
      type: 'lobehub',
    });
    // Only workspace admins change a workspace's LobeHub Skill connection;
    // members still see and use it.
    const server = useToolStore(lobehubSkillStoreSelectors.getServerByIdentifier(identifier));
    const scope = useLobehubSkillScope(server, label);
    const accountsNote = useDisconnectAccountsNote(identifier);
    const canEdit = canEditContent && scope.canManage;

    const handleConfirmDisconnect = useCallback(() => {
      if (!canEdit) return;

      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: [
          accountsNote,
          scope.disconnectNote,
          t('tools.lobehubSkill.disconnectConfirm.desc', { name: label }),
        ]
          .filter(Boolean)
          .join(' '),
        okButtonProps: { danger: true },
        okText: t('tools.lobehubSkill.disconnect'),
        onOk: async () => {
          const disconnected = await handleDisconnect();
          if (disconnected) onDisconnected?.();
        },
        title: t('tools.lobehubSkill.disconnectConfirm.title', { name: label }),
      });
    }, [accountsNote, canEdit, handleDisconnect, label, onDisconnected, scope.disconnectNote, t]);

    if (isConnected) {
      return (
        <Flexbox horizontal align={'center'} gap={8}>
          {scope.referenceNote && (
            <span style={{ color: cssVar.colorTextDescription, fontSize: 12 }}>
              {scope.referenceNote}
            </span>
          )}
          {scope.referenceNote && (
            <ManageTooltip title={canEdit ? undefined : scope.manageReason}>
              <Button
                disabled={!canCreate || !canEdit}
                icon={<KeyRound size="1em" />}
                loading={isConnecting}
                size="small"
                onClick={() => {
                  if (!canCreate || !canEdit) return;
                  handleConnect();
                }}
              >
                {t('tools.lobehubSkill.reference.replace')}
              </Button>
            </ManageTooltip>
          )}
          <ManageTooltip title={canEdit ? undefined : scope.manageReason}>
            <Button
              danger
              disabled={!canEdit}
              icon={<Unplug size="1em" />}
              loading={isConnecting}
              size="small"
              onClick={handleConfirmDisconnect}
            >
              {t('tools.lobehubSkill.disconnect')}
            </Button>
          </ManageTooltip>
        </Flexbox>
      );
    }

    return (
      <ManageTooltip title={canEdit ? undefined : scope.manageReason}>
        <Button
          disabled={!canCreate || !canEdit}
          icon={<SquareArrowOutUpRight size="1em" />}
          loading={isConnecting}
          size="small"
          onClick={() => {
            if (!canCreate || !canEdit) return;
            handleConnect();
          }}
        >
          {t('tools.lobehubSkill.connect')}
        </Button>
      </ManageTooltip>
    );
  },
);

LobehubConnectorAction.displayName = 'LobehubConnectorAction';

/**
 * Right panel for the Settings > Skill master-detail layout.
 *
 * - 'agent-skill': renders AgentSkillDetail inline (user/market agent skills with UUID id)
 * - 'builtin-skill': renders BuiltinSkill description panel (Artifacts, Task, etc.)
 * - 'builtin'/'plugin'/'mcp-connector': syncs connector entry, renders permission editor
 */
const SkillDetail = memo<SkillDetailProps>(({ identifier, type, onDelete, visibility }) => {
  const { t } = useTranslation('plugin');
  const { t: ts } = useTranslation('setting');

  const [syncing, setSyncing] = useState(false);
  const [noManifest, setNoManifest] = useState(false);
  const [migrateOpen, setMigrateOpen] = useState(false);

  const { allowed: canCreate } = usePermission('create_content');
  const { allowed: canEdit } = usePermission('edit_own_content');

  const syncBuiltinTool = useToolStore((s) => s.syncBuiltinTool);
  const syncPluginTools = useToolStore((s) => s.syncPluginTools);
  const syncToolsFromClient = useToolStore((s) => s.syncToolsFromClient);
  const fetchConnectors = useToolStore((s) => s.fetchConnectors);
  const deleteAgentSkill = useToolStore((s) => s.deleteAgentSkill);
  const connector = useToolStore(connectorSelectors.connectorByIdentifier(identifier, visibility));
  // For agent connectors the `identifier` slot carries the connector id; resolve
  // the row from the agent-bound pool to show its owning-agent usage block.
  const agentBoundConnector = useToolStore((s) =>
    type === 'agent-connector'
      ? (s.agentBoundConnectors ?? []).find((c) => c.id === identifier)
      : undefined,
  );
  // The list loads the agents' connectors, but a detail opened by link (or after a reload)
  // mounts while the list is hidden, where the list's effects never run.
  const isAgentBoundInit = useToolStore((s) => s.isAgentBoundInit);
  const useFetchAgentBoundConnectors = useToolStore((s) => s.useFetchAgentBoundConnectors);
  const agentBoundSync = useFetchAgentBoundConnectors(type === 'agent-connector');

  // Creator attribution for the row-level manage gate: agent skills carry it
  // on the skill row; connector-backed types on the connector row.
  const agentSkillRow = useToolStore(
    (s) =>
      agentSkillsSelectors
        .getAgentSkills(s)
        .find((sk) => sk.id === identifier || sk.identifier === identifier),
    isEqual,
  );
  const canManage = useResourceManageable(
    type === 'agent-skill' ? agentSkillRow?.userId : connector?.userId,
  );
  const manageTooltip = canManage
    ? undefined
    : t(
        'store.actions.manageOnlyCreator',
        'Only the creator or a workspace owner can manage this skill',
      );

  const notifyUninstallError = useCallback(
    (error: unknown) => {
      const httpStatus = (error as { data?: { httpStatus?: number } })?.data?.httpStatus;
      toast.error(
        httpStatus === 403
          ? t(
              'store.actions.manageOnlyCreator',
              'Only the creator or a workspace owner can manage this skill',
            )
          : t('store.actions.uninstallFailed', 'Uninstall failed, please try again'),
      );
    },
    [t],
  );

  // Legacy `user_installed_plugins` custom MCP that was never migrated to a
  // connector. Such a row has no `user_connectors` entry, so the panel falls
  // into the "no configurable permissions" empty state. We offer to upgrade it
  // in place via the connector migration flow instead of leaving a dead end.
  const legacyPluginRow = useToolStore(pluginSelectors.getInstalledPluginById(identifier), isEqual);
  const legacyPlugin = asLegacyMigrationPlugin(legacyPluginRow);
  const canMigrateLegacy = (type === 'mcp-connector' || type === 'plugin') && Boolean(legacyPlugin);
  // `syncPluginTools` can leave an endpointless marketplace connector that only
  // projects the legacy row's tools. It is not a migrated connector yet, so the
  // detail must still offer the upgrade instead of Refresh/Uninstall.
  const isLegacyEndpointlessProjection =
    canMigrateLegacy && !!connector && !hasCallableMcpEndpoint(connector);

  // For lobehub-connector: get the server's tool list from the store
  const lobehubServer = useToolStore(lobehubSkillStoreSelectors.getServerByIdentifier(identifier));
  const lobehubProvider =
    type === 'lobehub-connector' ? getLobehubSkillProviderById(identifier) : undefined;
  const lobehubLabel =
    type === 'lobehub-connector'
      ? lobehubProvider?.label || lobehubServer?.name || identifier
      : identifier;

  // For builtin-skill: look up from store
  const builtinSkill = useToolStore(
    (s) => s.builtinSkills?.find((sk) => sk.identifier === identifier),
    isEqual,
  );
  const { data: builtinSkillContent } = useSWR(
    builtinSkill ? ['builtin-skill-content', identifier] : null,
    async () => (await loadBuiltinSkill(identifier))?.content,
    { revalidateOnFocus: false },
  );

  const connectorPageId: ConnectorPageId | undefined =
    type === 'lobehub-connector' && hasConnectorPage(identifier) ? identifier : undefined;

  const isConnectorType =
    type === 'builtin' ||
    type === 'plugin' ||
    type === 'mcp-connector' ||
    type === 'lobehub-connector';

  const { title: builtinSkillTitle, description: builtinSkillDescription } =
    getLocalizedBuiltinSkillDetail(builtinSkill, identifier, ts);
  const noPermissionsTitle = getNoPermissionsTitle(identifier, type, ts);

  const renderLobehubConnectorAction = (onDisconnected?: () => void) => {
    if (type !== 'lobehub-connector') return undefined;

    return (
      <LobehubConnectorAction
        identifier={identifier}
        label={lobehubLabel}
        onDisconnected={onDisconnected}
      />
    );
  };

  useEffect(() => {
    if (!isConnectorType) return;

    setNoManifest(false);
    const ensureConnector = async () => {
      setSyncing(true);
      try {
        if (type === 'builtin') {
          await syncBuiltinTool(identifier);
        } else if (type === 'lobehub-connector') {
          // Use tools from the lobehub skill server (already fetched via OAuth flow)
          const tools = (lobehubServer?.tools ?? []).map((t) => ({
            description: t.description,
            inputSchema: t.inputSchema as Record<string, unknown>,
            toolName: t.name,
          }));
          if (tools.length === 0) {
            setNoManifest(true);
          } else {
            await syncToolsFromClient({
              identifier,
              name: lobehubServer?.name || identifier,
              sourceType: 'marketplace',
              tools,
            });
          }
        } else if (type === 'plugin') {
          await syncPluginTools(identifier);
        } else {
          await fetchConnectors();
        }
      } catch {
        setNoManifest(true);
      } finally {
        setSyncing(false);
      }
    };

    ensureConnector();
  }, [
    fetchConnectors,
    identifier,
    isConnectorType,
    lobehubServer?.name,
    lobehubServer?.tools,
    syncBuiltinTool,
    syncPluginTools,
    syncToolsFromClient,
    type,
  ]);

  const handleDeleteAgentSkill = () => {
    confirmModal({
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteAgentSkill(identifier);
          onDelete?.();
        } catch (error) {
          notifyUninstallError(error);
        }
      },
      content: t('store.actions.confirmUninstall'),
      okText: t('store.actions.uninstall'),
      title: t('store.actions.uninstall'),
    });
  };

  // ── Render by type ──────────────────────────────────────────────────────────

  if (type === 'agent-skill') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
        <div
          style={{
            alignItems: 'center',
            borderBlockEnd: '1px solid var(--lobe-color-border-secondary)',
            display: 'flex',
            flexShrink: 0,
            justifyContent: 'flex-end',
            padding: '8px 16px',
          }}
        >
          <ManageTooltip title={manageTooltip}>
            <Button
              danger
              disabled={!canEdit || !canManage}
              icon={<Trash2 size="1em" />}
              size="small"
              onClick={handleDeleteAgentSkill}
            >
              {t('store.actions.uninstall')}
            </Button>
          </ManageTooltip>
        </div>
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <Suspense
            fallback={
              <div style={{ padding: 24 }}>
                <Skeleton.Text rows={6} />
              </div>
            }
          >
            <AgentSkillDetail skillId={identifier} />
          </Suspense>
        </div>
      </div>
    );
  }

  // Agent-owned connector (unified settings): the `identifier` slot
  // carries the connector id (not the slug — agent connectors can share a slug
  // with a base connector). Reuse the same ConnectorDetail as base connectors so
  // tool-permission editing, sync and delete behave identically; it resolves the
  // row from the agent-bound pool via the id-aware connector selectors.
  if (type === 'agent-connector') {
    const usageAgentId = agentBoundConnector?.agentId;
    return (
      <AsyncBoundary
        data={isAgentBoundInit || undefined}
        error={agentBoundSync.error}
        isLoading={agentBoundSync.isValidating}
        loading={<ArticleSketch />}
        onRetry={agentBoundSync.revalidate}
      >
        <ConnectorDetail
          connectorId={identifier}
          agentTitle={agentDisplayName({
            name: agentBoundConnector?.agentName,
            title: agentBoundConnector?.agentTitle,
          })}
          middleSlot={
            usageAgentId ? (
              <Suspense fallback={null}>
                <AgentConnectorUsage
                  agentAvatar={agentBoundConnector?.agentAvatar}
                  agentId={usageAgentId}
                  agentTitle={agentDisplayName({
                    name: agentBoundConnector?.agentName,
                    title: agentBoundConnector?.agentTitle,
                  })}
                />
              </Suspense>
            ) : undefined
          }
          onDelete={onDelete}
        />
      </AsyncBoundary>
    );
  }

  if (type === 'builtin-skill') {
    return (
      <div style={{ flex: 1, overflow: 'auto' }}>
        <div {...stylex.props(styles.header)}>
          <div style={{ alignItems: 'flex-start', display: 'flex', gap: 12 }}>
            {builtinSkill?.avatar && <Avatar avatar={builtinSkill.avatar} size={40} />}
            <div>
              <div {...stylex.props(styles.name)}>{builtinSkillTitle}</div>
              {builtinSkillDescription && (
                <div {...stylex.props(styles.description)}>{builtinSkillDescription}</div>
              )}
            </div>
          </div>
        </div>
        {builtinSkillContent && (
          <div style={{ padding: '16px 24px' }}>
            <Markdown variant="chat">{builtinSkillContent}</Markdown>
          </div>
        )}
      </div>
    );
  }

  // Connector types: builtin tool / plugin / mcp-connector
  if (syncing) {
    return (
      <div style={{ padding: 24 }}>
        <Skeleton.Text rows={6} />
      </div>
    );
  }

  if (noManifest || !connector || isLegacyEndpointlessProjection) {
    return (
      <div {...stylex.props(styles.noPermissions)}>
        <div {...stylex.props(styles.noPermissionsHeader)}>
          <div {...stylex.props(styles.noPermissionsTitle)}>
            {type === 'lobehub-connector' ? lobehubLabel : noPermissionsTitle}
          </div>
          {canMigrateLegacy ? (
            <Button
              disabled={!canCreate || !canEdit}
              icon={<Wrench size="1em" />}
              size="small"
              variant="primary"
              onClick={() => {
                if (!canCreate || !canEdit) return;
                setMigrateOpen(true);
              }}
            >
              {ts('tools.legacyConnector.configure')}
            </Button>
          ) : (
            renderLobehubConnectorAction()
          )}
        </div>
        {canMigrateLegacy
          ? ts('tools.legacyConnector.upgradeDesc')
          : ts('tools.noConfigurablePermissions')}
        {connectorPageId && (
          <div style={{ marginBlockStart: 24 }}>
            <Suspense fallback={null}>
              <ConnectorPageContent identifier={connectorPageId} />
            </Suspense>
          </div>
        )}
        {canMigrateLegacy && legacyPlugin && (
          <CustomConnectorModal
            legacyPlugin={legacyPlugin}
            open={migrateOpen}
            onClose={() => setMigrateOpen(false)}
            onEditSuccess={() => {
              setMigrateOpen(false);
              setNoManifest(false);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <ConnectorDetail
      connectorId={connector.id}
      lifecycleActions={renderLobehubConnectorAction(() => setNoManifest(true))}
      middleSlot={
        type === 'lobehub-connector' ? (
          <>
            <LobehubSkillAccounts
              canEdit={canEdit}
              identifier={identifier}
              key={identifier}
              label={lobehubLabel}
            />
            {connectorPageId && (
              <Suspense fallback={null}>
                <ConnectorPageContent identifier={connectorPageId} />
              </Suspense>
            )}
          </>
        ) : undefined
      }
      onDelete={onDelete}
    />
  );
});

SkillDetail.displayName = 'SkillDetail';

/** These pages also manage an integration, so they have content before an account connects. */
const SkillDetailEntry = memo<SkillDetailProps>((props) =>
  props.type === 'lobehub-connector' && hasConnectorPage(props.identifier) ? (
    <Suspense
      fallback={
        <div style={{ padding: 24 }}>
          <Skeleton.Text rows={6} />
        </div>
      }
    >
      <ConnectorGate identifier={props.identifier}>
        <SkillDetail {...props} />
      </ConnectorGate>
    </Suspense>
  ) : (
    <SkillDetail {...props} />
  ),
);

SkillDetailEntry.displayName = 'SkillDetailEntry';

export default SkillDetailEntry;
