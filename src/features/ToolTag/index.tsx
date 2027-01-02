'use client';

import { type ComposioAppType } from '@lobechat/const';
import { COMPOSIO_APP_TYPES } from '@lobechat/const';
import { Avatar, cssVar, Icon, Tag } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { memo, useMemo } from 'react';

import PluginAvatar from '@/components/Plugins/PluginAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { useDiscoverStore } from '@/store/discover';
import { pluginSelectors as discoverPluginSelectors } from '@/store/discover/selectors';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useToolStore } from '@/store/tool';
import {
  builtinToolSelectors,
  composioStoreSelectors,
  pluginSelectors,
} from '@/store/tool/selectors';

/**
 * Composio server icon component
 */
const ComposioIcon = memo<Pick<ComposioAppType, 'icon' | 'label'>>(({ icon, label }) => {
  if (typeof icon === 'string') {
    return <img alt={label} height={16} src={icon} style={{ flexShrink: 0 }} width={16} />;
  }

  return <Icon fill={cssVar.colorText} icon={icon} size={ICON_SIZE.md} />;
});

const styles = stylex.create({
  compact: {
    height: 'auto !important',
    // The autofix splits `'0 !important'` into broken longhands, and valid-styles rejects
    // `!important` on borderStyle. Neither needs it: Tag sets no inline padding or border style,
    // and its own rules sit in @layer lobe-ui, below these.
    padding: 0,
    borderWidth: 'medium !important',
    borderStyle: 'none',
    borderColor: 'currentcolor !important',
    backgroundColor: 'transparent !important',
    backgroundImage: 'none !important',
  },
  tag: {
    height: '24px !important',
    borderRadius: `${sxVar.borderRadiusSM} !important`,
  },
});

export interface ToolTagProps {
  /**
   * The tool identifier to display
   */
  identifier: string;
  /**
   * Variant style of the tag
   * - 'default': normal tag with background and border
   * - 'compact': no padding, no background, no border (text only with icon)
   * @default 'default'
   */
  variant?: 'compact' | 'default';
}

/**
 * A readonly tag component that displays tool information based on identifier.
 * Unlike PluginTag, this component is not closable and is designed for display-only purposes.
 */
const ToolTag = memo<ToolTagProps>(({ identifier, variant = 'default' }) => {
  const isCompact = variant === 'compact';

  // Get local plugin lists
  const builtinList = useToolStore(builtinToolSelectors.metaList, isEqual);
  const installedPluginList = useToolStore(pluginSelectors.installedPluginMetaList, isEqual);

  // Composio related state
  const allComposioServers = useToolStore(composioStoreSelectors.getServers, isEqual);
  const isComposioEnabledInEnv = useServerConfigStore(serverConfigSelectors.enableComposio);

  // Check if plugin is installed
  const isInstalled = useToolStore(pluginSelectors.isPluginInstalled(identifier));

  // Try to find in local lists first (including Composio)
  const localMeta = useMemo(() => {
    // Check if it's a Composio server type
    if (isComposioEnabledInEnv) {
      const composioType = COMPOSIO_APP_TYPES.find((type) => type.identifier === identifier);
      if (composioType) {
        const connectedServer = allComposioServers.find((s) => s.identifier === identifier);
        return {
          icon: composioType.icon,
          isInstalled: !!connectedServer,
          label: composioType.label,
          title: composioType.label,
          type: 'composio' as const,
        };
      }
    }

    const builtinMeta = builtinList.find((p) => p.identifier === identifier);
    if (builtinMeta) {
      return {
        avatar: builtinMeta.meta.avatar,
        isInstalled: true,
        title: builtinMeta.meta.title,
        type: 'builtin' as const,
      };
    }

    const installedMeta = installedPluginList.find((p) => p.identifier === identifier);
    if (installedMeta) {
      return {
        avatar: installedMeta.avatar,
        isInstalled: true,
        title: installedMeta.title,
        type: 'plugin' as const,
      };
    }

    return null;
  }, [identifier, builtinList, installedPluginList, isComposioEnabledInEnv, allComposioServers]);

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
    avatar: remoteData?.avatar,
    isInstalled: false,
    title: remoteData?.title || identifier,
    type: 'plugin' as const,
  };

  const displayTitle = isLoading ? 'Loading...' : meta.title;

  // Render icon based on type
  const renderIcon = () => {
    // Composio type has icon property
    if (meta.type === 'composio' && 'icon' in meta && 'label' in meta) {
      return <ComposioIcon icon={meta.icon} label={meta.label} />;
    }

    // Builtin type has avatar
    if (meta.type === 'builtin' && 'avatar' in meta && meta.avatar) {
      return <Avatar avatar={meta.avatar} shape={'square'} size={16} style={{ flexShrink: 0 }} />;
    }

    // Plugin type
    if ('avatar' in meta) {
      return <PluginAvatar avatar={meta.avatar} size={16} />;
    }

    return null;
  };

  return (
    <Tag
      className={stylex.props(isCompact ? styles.compact : styles.tag).className}
      icon={renderIcon()}
      variant={isCompact ? 'borderless' : 'filled'}
    >
      {displayTitle}
    </Tag>
  );
});

ToolTag.displayName = 'ToolTag';

export default ToolTag;
