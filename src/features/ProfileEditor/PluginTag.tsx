'use client';

import type { ComposioAppType, LobehubSkillProviderType } from '@lobechat/const';
import { getCliConnectorById, resolveConnectorCatalogItem } from '@lobechat/const';
import { ActionIcon, Avatar, cssVar, Flexbox, Icon, Switch, Tag, Text, Tooltip } from '@lobehub/ui';
import { McpIcon, SkillsIcon } from '@lobehub/ui/icons';
import { cssVar as stylexCssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { AlertCircle, Loader2, Square, SquareCheckBig, SquareMinus, X } from 'lucide-react';
import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import MarketSkillIcon from '@/components/MarketSkillIcon';
import PluginAvatar from '@/components/Plugins/PluginAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { useIsDark } from '@/hooks/useIsDark';
import { useDiscoverStore } from '@/store/discover';
import { pluginSelectors as discoverPluginSelectors } from '@/store/discover/selectors';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useToolStore } from '@/store/tool';
import {
  agentSkillsSelectors,
  builtinToolSelectors,
  composioStoreSelectors,
  lobehubSkillStoreSelectors,
  pluginSelectors,
} from '@/store/tool/selectors';
import { type LobeToolMetaWithAvailability } from '@/store/tool/slices/builtin/selectors';
import { connectorSelectors } from '@/store/tool/slices/connector/selectors';

import { type ItemConnection, type ItemDetail } from './ItemDetailPanel';
import ItemRow from './ItemRow';
import { useBuiltinToolApi } from './useBuiltinToolApi';

/**
 * Composio server icon component
 */
const ComposioIcon = memo<Pick<ComposioAppType, 'icon' | 'label'>>(({ icon, label }) => {
  if (typeof icon === 'string') {
    return <img alt={label} height={16} src={icon} style={{ flexShrink: 0 }} width={16} />;
  }

  return <Icon fill={cssVar.colorText} icon={icon} size={ICON_SIZE.md} />;
});

/**
 * LobeHub Skill Provider icon component
 */
const LobehubSkillIcon = memo<Pick<LobehubSkillProviderType, 'icon' | 'label'>>(
  ({ icon, label }) => {
    if (typeof icon === 'string') {
      return <img alt={label} height={16} src={icon} style={{ flexShrink: 0 }} width={16} />;
    }

    return <Icon fill={cssVar.colorText} icon={icon} size={ICON_SIZE.md} />;
  },
);

// Stable empty reference for the connector-list read when attribution is off,
// so `showAuthor={false}` tags never subscribe to connector list changes.
const EMPTY_CONNECTORS: ReturnType<typeof connectorSelectors.connectorList> = [];
const emptyConnectorList = () => EMPTY_CONNECTORS;

const spin = stylex.keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
});

const styles = stylex.create({
  loadingIcon: {
    flexShrink: 0,
    color: stylexCssVar.colorTextSecondary,
    animationName: spin,
    animationDuration: '1s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  tag: {
    height: '28px !important',
    borderRadius: `${stylexCssVar.borderRadiusSM} !important`,
  },
  warningIcon: {
    flexShrink: 0,
    color: stylexCssVar.colorWarning,
  },
});

const tagClassName = stylex.props(styles.tag).className;

export interface PluginTagProps {
  /**
   * When set, an identifier owned/mounted by this agent resolves as installed
   * (agent connectors live on the agent's own rows, not the user's stores),
   * so an agent-exclusive connector doesn't render as "Not Installed".
   */
  agentId?: string;
  /**
   * In a row, which connection the item runs on for this agent, when that is worth saying:
   * a short label beside the name, and a sentence about it in the item's details.
   */
  connection?: ItemConnection;
  disabled?: boolean;
  /** In a row, an on/off switch for the item; `onToggle` makes it appear. */
  enabled?: boolean;
  /** Trailing controls of a `row` (e.g. a link to manage the tool); ignored by the chip. */
  extra?: React.ReactNode;
  /**
   * Renders the `selectable` checkbox in the "some but not all" state (a minus
   * box instead of a tick), the antd `indeterminate` / Gmail select-all
   * convention. Only meaningful together with `selected`: the chip represents
   * a container whose children are partially selected — e.g. an agent-share
   * tool granted for some of its APIs but not all.
   */
  indeterminate?: boolean;
  /** In a row, name the kind as a skill rather than by how the item is stored. */
  isSkill?: boolean;
  /** In a row, opens the item's details. */
  onOpen?: (detail: ItemDetail) => void;
  onRemove?: (e: React.MouseEvent) => void;
  /** Fires when the checkbox/tag is toggled in `selectable` mode. */
  onSelect?: () => void;
  onToggle?: (next: boolean) => void;
  pluginId: string | { enabled: boolean; identifier: string; settings: Record<string, any> };
  /**
   * Whether the remove (×) button is shown. Default true. Set false to keep the
   * tag interactive (clickable to open detail) while hiding removal — e.g. a
   * shared workspace connector the current member isn't allowed to delete
   * (only its creator or a workspace owner can).
   */
  removable?: boolean;
  /**
   * Render as a selectable chip: a leading checkbox, no remove (×) button, and
   * the whole tag toggles selection. Used by the multi-select "copy" flow.
   */
  selectable?: boolean;
  /** Selection state in `selectable` mode. */
  selected?: boolean;
  /**
   * Show a trailing avatar attributing the connector to the member who
   * authorized it ("authorized by X"). Resolved from the connector rows in the
   * store (agent-scoped row when `agentId` is set, else the base/workspace row).
   * Only meaningful in a workspace — callers pass it when several members may
   * share the agent, so a teammate can see WHOSE credentials a tool runs under.
   * @default false
   */
  showAuthor?: boolean;
  /**
   * Whether to show "Desktop Only" label for tools not available in web
   * @default false
   */
  showDesktopOnlyLabel?: boolean;
  /** In a row, replaces the kind label, e.g. where a skill comes from. */
  tagLabel?: string;
  /**
   * Whether to use allMetaList (includes hidden tools) or metaList
   * @default false
   */
  useAllMetaList?: boolean;
  /**
   * `chip` is the compact tag used inside menus and inline lists; `row` is one line of a
   * list — icon, name, what kind of tool it is, and the remove action.
   * @default 'chip'
   */
  variant?: 'chip' | 'row';
}

const PluginTag = memo<PluginTagProps>(
  ({
    agentId,
    connection,
    pluginId,
    onRemove,
    onSelect,
    indeterminate = false,
    removable = true,
    selectable = false,
    selected = false,
    disabled,
    showAuthor = false,
    showDesktopOnlyLabel = false,
    useAllMetaList = false,
    variant = 'chip',
    extra,
    isSkill = false,
    enabled = true,
    onToggle,
    onOpen,
    tagLabel,
  }) => {
    const isDarkMode = useIsDark();
    const { t } = useTranslation('setting');

    // Extract identifier
    const identifier = typeof pluginId === 'string' ? pluginId : pluginId?.identifier;
    const showMarketSkillIcon = useToolStore(
      (s) =>
        variant === 'row' &&
        isSkill &&
        agentSkillsSelectors.getAgentSkillByIdentifier(identifier)(s)?.source === 'market',
    );

    // Agent-scoped connectors (empty unless agentId is provided).
    const agentConnectors = useToolStore(
      connectorSelectors.agentConnectors(agentId ?? ''),
      isEqual,
    );

    // Base/workspace connector rows — used to attribute a tool to its authorizing
    // member. Only read when `showAuthor` so non-attributing call sites don't
    // re-render on connector list changes.
    const connectorList = useToolStore(
      showAuthor ? connectorSelectors.connectorList : emptyConnectorList,
      isEqual,
    );

    // The member who authorized this connector: prefer the agent-scoped row
    // (agent dimension) over the base/workspace row. `null` when not attributable
    // (builtin tool, remote plugin, or attribution disabled).
    const author = useMemo(() => {
      if (!showAuthor) return null;
      const row =
        (agentId ? agentConnectors.find((c) => c.identifier === identifier) : undefined) ??
        connectorList.find((c) => c.identifier === identifier);
      if (!row?.authorizedByName) return null;
      return { avatar: row.authorizedByAvatar ?? undefined, name: row.authorizedByName };
    }, [showAuthor, agentId, agentConnectors, connectorList, identifier]);

    // Get local plugin lists - use allMetaList or metaList based on prop
    const builtinList = useToolStore(
      useAllMetaList ? builtinToolSelectors.allMetaList : builtinToolSelectors.metaList,
      isEqual,
    );
    const installedPluginList = useToolStore(pluginSelectors.installedPluginMetaList, isEqual);

    // Composio-related state
    const allComposioServers = useToolStore(composioStoreSelectors.getServers, isEqual);
    const isComposioEnabledInEnv = useServerConfigStore(serverConfigSelectors.enableComposio);

    // LobeHub Skill-related state
    const allLobehubSkillServers = useToolStore(lobehubSkillStoreSelectors.getServers, isEqual);
    const isLobehubSkillEnabled = useServerConfigStore(serverConfigSelectors.enableLobehubSkill);

    // Custom connector state
    const customConnectors = useToolStore(connectorSelectors.customConnectors, isEqual);
    // Marketplace MCPs installed on the connector path, without a legacy plugin row
    const marketplaceConnectors = useToolStore(
      connectorSelectors.marketplaceMcpConnectors,
      isEqual,
    );

    // Check if plugin is installed
    const isInstalled = useToolStore(pluginSelectors.isPluginInstalled(identifier));

    // Try to find in local lists first (including Composio and LobehubSkill)
    const localMeta = useMemo(() => {
      // Agent-owned/mounted connector: resolve as installed even though it isn't
      // in the user-scoped stores. The icon still comes from the normal
      // resolution below (composio/lobehub/builtin/plugin), with an MCP fallback
      // at the end for an agent-only connector absent from every user list.
      const agentConn = agentId
        ? agentConnectors.find((c) => c.identifier === identifier)
        : undefined;
      const agentInstalled = !!agentConn;

      const connector = resolveConnectorCatalogItem(identifier, {
        composio: isComposioEnabledInEnv,
        lobehub: isLobehubSkillEnabled,
      });
      if (connector?.type === 'lobehub') {
        const connectedServer = allLobehubSkillServers.find((s) => s.identifier === identifier);
        return {
          availableInWeb: true,
          icon: connector.provider.icon,
          isInstalled: !!connectedServer || agentInstalled,
          label: connector.provider.label,
          title: connector.provider.label,
          type: 'lobehub-skill' as const,
        };
      }
      if (connector?.type === 'composio') {
        const connectedServer = allComposioServers.find((s) => s.identifier === identifier);
        return {
          availableInWeb: true,
          icon: connector.serverType.icon,
          isInstalled: !!connectedServer || agentInstalled,
          label: connector.serverType.label,
          title: connector.serverType.label,
          type: 'composio' as const,
        };
      }

      // A CLI connector (Feishu): a connected app like GitHub, run through its CLI
      const cliConnector = getCliConnectorById(identifier);
      if (cliConnector) {
        return {
          availableInWeb: true,
          avatar: cliConnector.icon,
          description: t(`tools.cliConnectors.${identifier}.description` as any, {
            defaultValue: cliConnector.description,
          }),
          isInstalled: true,
          title: t(`tools.cliConnectors.${identifier}.title` as any, {
            defaultValue: cliConnector.label,
          }),
          type: 'cli-connector' as const,
        };
      }

      // Check if it's a custom connector
      const customConnector = customConnectors.find((c) => c.identifier === identifier);
      if (customConnector) {
        return {
          availableInWeb: true,
          icon: McpIcon,
          isInstalled: true,
          label: customConnector.name || customConnector.identifier,
          title: customConnector.name || customConnector.identifier,
          type: 'custom-connector' as const,
        };
      }

      const builtinMeta = builtinList.find((p) => p.identifier === identifier);
      if (builtinMeta) {
        // availableInWeb is only present when using allMetaList
        const availableInWeb =
          useAllMetaList && 'availableInWeb' in builtinMeta
            ? (builtinMeta as LobeToolMetaWithAvailability).availableInWeb
            : true;
        return {
          availableInWeb,
          avatar: builtinMeta.meta.avatar,
          description: t(`tools.builtins.${identifier}.description` as any, {
            defaultValue: builtinMeta.meta.description || '',
          }),
          isInstalled: true,
          title: t(`tools.builtins.${identifier}.title` as any, {
            defaultValue: builtinMeta.meta.title || identifier,
          }),
          type: 'builtin' as const,
        };
      }

      const installedMeta = installedPluginList.find((p) => p.identifier === identifier);
      if (installedMeta) {
        return {
          availableInWeb: true,
          avatar: installedMeta.avatar,
          description: installedMeta.description,
          isInstalled: true,
          title: installedMeta.title,
          type: 'plugin' as const,
        };
      }

      // A marketplace MCP installed as a connector alone: listed as the plugin it
      // replaces, as Settings lists it
      const marketplaceConnector = marketplaceConnectors.find((c) => c.identifier === identifier);
      if (marketplaceConnector) {
        const { avatar, description } = marketplaceConnector.metadata ?? {};
        return {
          availableInWeb: true,
          avatar: typeof avatar === 'string' ? avatar : undefined,
          description: typeof description === 'string' ? description : undefined,
          isInstalled: true,
          title: marketplaceConnector.name || identifier,
          type: 'plugin' as const,
        };
      }

      // Agent-only connector not found in any user store: use its own row + MCP
      // icon so it renders installed (not a warning "Not Installed" chip).
      if (agentConn) {
        return {
          availableInWeb: true,
          description:
            typeof agentConn.metadata?.description === 'string'
              ? agentConn.metadata.description
              : undefined,
          icon: McpIcon,
          isInstalled: true,
          label: agentConn.name || identifier,
          title: agentConn.name || identifier,
          type: 'custom-connector' as const,
        };
      }

      return null;
    }, [
      identifier,
      agentId,
      agentConnectors,
      builtinList,
      installedPluginList,
      isComposioEnabledInEnv,
      allComposioServers,
      isLobehubSkillEnabled,
      allLobehubSkillServers,
      customConnectors,
      marketplaceConnectors,
      t,
      useAllMetaList,
    ]);

    // Fetch from remote if not found locally
    const usePluginDetail = useDiscoverStore((s) => s.useFetchPluginDetail);
    const { isLoading, queryKey } = usePluginDetail({
      identifier: !localMeta && !isInstalled ? identifier : undefined,
      withManifest: false,
    });
    // The replica view of this identifier; the sync hook only reports the fetch flags.
    const remoteData = useDiscoverStore(discoverPluginSelectors.pluginDetail(queryKey));

    // Determine final metadata
    const meta = localMeta || {
      availableInWeb: true,
      avatar: remoteData?.avatar,
      isInstalled: false,
      title: remoteData?.title || identifier,
      type: 'plugin' as const,
    };

    // Use identifier as title when loading, otherwise use meta.title
    const displayTitle = meta.title;
    const isDesktopOnly = showDesktopOnlyLabel && !meta.availableInWeb;

    // Render icon based on type
    const renderIcon = () => {
      // Show loading spinner when loading
      if (isLoading) {
        return <Loader2 {...stylex.props(styles.loadingIcon)} size={ICON_SIZE.sm} />;
      }

      // Show warning icon when not installed
      if (!meta.isInstalled) {
        return <AlertCircle {...stylex.props(styles.warningIcon)} size={ICON_SIZE.sm} />;
      }

      if (showMarketSkillIcon) {
        return (
          <MarketSkillIcon
            fallback={<Icon icon={SkillsIcon} size={ICON_SIZE.md} />}
            identifier={identifier}
            name={displayTitle}
            size={ICON_SIZE.md}
          />
        );
      }

      // Composio type has icon property
      if (meta.type === 'composio' && 'icon' in meta && 'label' in meta) {
        return <ComposioIcon icon={meta.icon} label={meta.label} />;
      }

      // LobeHub Skill type has icon property
      if (meta.type === 'lobehub-skill' && 'icon' in meta && 'label' in meta) {
        return <LobehubSkillIcon icon={meta.icon} label={meta.label} />;
      }

      // Custom connector type
      if (meta.type === 'custom-connector') {
        return <Icon fill={cssVar.colorText} icon={McpIcon} size={ICON_SIZE.md} />;
      }

      // Builtin type has avatar
      if (
        (meta.type === 'builtin' || meta.type === 'cli-connector') &&
        'avatar' in meta &&
        meta.avatar
      ) {
        return <Avatar avatar={meta.avatar} shape={'square'} size={16} style={{ flexShrink: 0 }} />;
      }

      // A skill the server provides may come without an avatar
      if (isSkill && !('avatar' in meta && meta.avatar)) {
        return <Icon icon={SkillsIcon} size={ICON_SIZE.md} />;
      }

      // Plugin type
      if ('avatar' in meta) {
        return <PluginAvatar avatar={meta.avatar} size={16} />;
      }

      return null;
    };

    // Build display text
    const getDisplayText = () => {
      let text = displayTitle;
      if (isDesktopOnly) {
        text += ` (${t('tools.desktopOnly', { defaultValue: 'Desktop Only' })})`;
      }
      // Don't show "Not Installed" when loading
      if (!meta.isInstalled && !isLoading) {
        text += ` (${t('tools.notInstalled', { defaultValue: 'Not Installed' })})`;
      }
      return text;
    };

    // Only show error state when not installed and not loading
    const showErrorState = !meta.isInstalled && !isLoading;

    // The tools an item brings, for its count and its details.
    const builtinApi = useBuiltinToolApi(identifier);
    const connectorTools = (
      agentConnectors.find((c) => c.identifier === identifier) ??
      customConnectors.find((c) => c.identifier === identifier) ??
      marketplaceConnectors.find((c) => c.identifier === identifier)
    )?.tools;
    const toolList: ItemDetail['tools'] = connectorTools?.length
      ? connectorTools.map((tool) => ({
          description: tool.description,
          name: tool.displayName || tool.toolName,
        }))
      : (builtinApi ?? []).map((api) => ({ description: api.description, name: api.name }));

    if (variant === 'row') {
      const description =
        'description' in meta && typeof meta.description === 'string'
          ? meta.description
          : undefined;

      const kindLabel = tagLabel ?? t(`settingAgent.tools.type.${isSkill ? 'skill' : meta.type}`);
      const title = getDisplayText() ?? identifier;

      return (
        <ItemRow
          danger={showErrorState}
          description={description}
          icon={renderIcon()}
          tag={kindLabel}
          title={title}
          actions={
            <>
              {extra}
              {onToggle ? (
                <Switch
                  checked={enabled}
                  disabled={disabled}
                  size={'small'}
                  title={t(enabled ? 'settingAgent.tools.disable' : 'settingAgent.tools.enable')}
                  onChange={(next) => onToggle(next)}
                />
              ) : null}
              {removable && !disabled ? (
                <ActionIcon
                  aria-label={t('settingAgent.tools.remove')}
                  icon={X}
                  size={'small'}
                  title={t('settingAgent.tools.remove')}
                  onClick={(e) => onRemove?.(e)}
                />
              ) : null}
            </>
          }
          meta={
            <>
              {toolList.length > 0 ? (
                <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
                  {t('settingAgent.tools.toolCount', { count: toolList.length })}
                </Text>
              ) : null}
              {author ? (
                <Tooltip title={t('settingAgent.agentTools.authorizedBy', { name: author.name })}>
                  <Avatar
                    avatar={author.avatar}
                    size={20}
                    style={{ flexShrink: 0 }}
                    title={author.name}
                  />
                </Tooltip>
              ) : null}
              {connection?.label ? (
                <Tooltip title={connection.desc}>
                  <Tag style={{ flex: 'none', margin: 0 }}>{connection.label}</Tag>
                </Tooltip>
              ) : null}
            </>
          }
          onClick={
            onOpen
              ? () =>
                  onOpen({
                    connection,
                    description,
                    icon: renderIcon(),
                    identifier,
                    isSkill,
                    tag: kindLabel,
                    title,
                    tools: toolList,
                  })
              : undefined
          }
        />
      );
    }

    return (
      <Tag
        className={tagClassName}
        closable={removable && !disabled && !selectable}
        closeIcon={<X size={ICON_SIZE.xs} />}
        color={showErrorState ? 'error' : undefined}
        style={selectable ? { cursor: 'pointer' } : undefined}
        variant={isDarkMode ? 'filled' : 'outlined'}
        icon={
          selectable ? (
            <Flexbox horizontal align={'center'} gap={6}>
              <Icon
                icon={selected ? (indeterminate ? SquareMinus : SquareCheckBig) : Square}
                size={ICON_SIZE.sm}
                style={{ color: selected ? cssVar.colorPrimary : cssVar.colorTextQuaternary }}
              />
              {renderIcon()}
            </Flexbox>
          ) : (
            renderIcon()
          )
        }
        title={
          showErrorState
            ? t('tools.notInstalledWarning', { defaultValue: 'This tool is not installed' })
            : undefined
        }
        onClick={selectable ? onSelect : undefined}
        onClose={(e) => {
          if (disabled) return;

          onRemove?.(e);
        }}
      >
        {author ? (
          <Flexbox horizontal align={'center'} gap={4}>
            {getDisplayText()}
            <Tooltip title={t('settingAgent.agentTools.authorizedBy', { name: author.name })}>
              <Avatar
                avatar={author.avatar}
                size={16}
                style={{ flexShrink: 0 }}
                title={author.name}
              />
            </Tooltip>
          </Flexbox>
        ) : (
          getDisplayText()
        )}
      </Tag>
    );
  },
);

PluginTag.displayName = 'PluginTag';

export default PluginTag;
