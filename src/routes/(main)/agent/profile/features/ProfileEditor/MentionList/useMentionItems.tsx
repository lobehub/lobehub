import { type ComposioAppType } from '@lobechat/const';
import { COMPOSIO_APP_TYPES } from '@lobechat/const';
import { ToolNameResolver } from '@lobechat/context-engine';
import { type API } from '@lobechat/prompts';
import { apiPrompt, toolPrompt } from '@lobechat/prompts';
import { type ToolManifest } from '@lobechat/types';
import { type IEditor } from '@lobehub/editor';
import { INSERT_MENTION_COMMAND } from '@lobehub/editor';
import { cssVar, Icon, Image } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo, useCallback, useMemo } from 'react';

import PluginAvatar from '@/components/Plugins/PluginAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { applyToolNameMaxLength } from '@/helpers/applyToolNameMaxLength';
import { globalAgentContextManager } from '@/helpers/GlobalAgentContextManager';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { pluginHelpers, useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';
import { hydrationPrompt } from '@/utils/promptTemplate';

import MentionDropdown from './MentionDropdown';
import { type MentionListOption, type MentionMetadata } from './types';

// Get Composio server type config by identifier
const getComposioAppType = (identifier: string) =>
  COMPOSIO_APP_TYPES.find((type) => type.identifier === identifier);

/**
 * Composio server icon component
 * For string type icon, renders using Image component
 * For IconType type icon, renders using Icon component and sets fill color based on theme
 */
const ComposioIcon = memo<Pick<ComposioAppType, 'icon' | 'label'>>(({ icon, label }) => {
  if (typeof icon === 'string') {
    return <Image alt={label} height={20} src={icon} style={{ flex: 'none' }} width={20} />;
  }

  // Fill with theme color, automatically adapts in dark mode
  return <Icon fill={cssVar.colorText} icon={icon} size={ICON_SIZE.xl} />;
});

const toolNameResolver = new ToolNameResolver();

const buildApiList = (identifier: string, manifest?: ToolManifest): API[] => {
  if (!manifest?.api) return [];

  return manifest.api.map((api) => ({
    desc: api.description || '',
    name: toolNameResolver.generate(identifier, api.name, manifest.type),
  }));
};

const hydrateSystemRole = (systemRole?: string) => {
  if (!systemRole) return '';

  return hydrationPrompt(systemRole, globalAgentContextManager.getContext());
};

const resolveInstructions = (
  metadata: MentionMetadata,
  manifest?: ToolManifest,
  fallbackDesc?: string,
) => {
  if (metadata.instructions) return metadata.instructions;

  if (manifest?.systemRole) return hydrateSystemRole(manifest.systemRole);

  return metadata.description || fallbackDesc || pluginHelpers.getPluginDesc(manifest?.meta) || '';
};

const resolveApiName = (
  metadata: MentionMetadata,
  manifest: ToolManifest | undefined,
  pluginId?: string,
  fallbackLabel?: string,
) => {
  if (metadata.identifier) return metadata.identifier;

  const sourceId = pluginId || manifest?.identifier || '';

  if (metadata.label) {
    return toolNameResolver.generate(sourceId, metadata.label, manifest?.type);
  }

  const firstApi = manifest?.api?.[0]?.name;

  if (firstApi) {
    return toolNameResolver.generate(sourceId, firstApi, manifest?.type);
  }

  return fallbackLabel;
};

const resolveApiDescription = (
  metadata: MentionMetadata,
  manifest: ToolManifest | undefined,
  pluginId: string | undefined,
  apiName?: string,
) => {
  if (metadata.description) return metadata.description;

  if (!manifest?.api?.length || !apiName) return '';

  const sourceId = pluginId || manifest.identifier;
  const matched = manifest.api.find((api) => {
    const fullName = toolNameResolver.generate(sourceId, api.name, manifest.type);

    return fullName === apiName || api.name === apiName;
  });

  return matched?.description || '';
};

const useMentionOptions = () => {
  const { allowed: canEdit } = usePermission('edit_own_content');
  // The agent being edited: the one `toggleAgentPlugin` enables a mention on
  const agentId = useAgentStore((s) => s.activeAgentId);
  const installedTools = useToolStore(
    (s) => toolSelectors.discoverableMetaList(s, agentId),
    isEqual,
  );
  const toggleAgentPlugin = useAgentStore((s) => s.toggleAgentPlugin);

  const baseItems = useMemo<MentionListOption[]>(() => {
    // Mention metadata carries generated tool names, so it has to honour the
    // deployment's `TOOL_NAME_MAX_LENGTH` like the tools payload does.
    applyToolNameMaxLength();
    const state = useToolStore.getState();

    return installedTools.map((tool) => {
      const manifest = toolSelectors.getManifestById(tool.identifier)(state);
      const label = pluginHelpers.getPluginTitle(tool.meta) || tool.identifier;
      const description = pluginHelpers.getPluginDesc(tool.meta);
      const apis = buildApiList(manifest?.identifier || tool.identifier, manifest);

      const createMetadata = (): MentionMetadata => ({
        apis: apis.map((api) => ({ ...api })),
        description,
        identifier: tool.identifier,
        label,
        pluginType: manifest?.type,
        type: 'collection',
      });

      // Prefer Composio icon, fall back to PluginAvatar
      const composioServerType = getComposioAppType(tool.identifier);
      const icon = composioServerType ? (
        <ComposioIcon icon={composioServerType.icon} label={composioServerType.label} />
      ) : (
        <PluginAvatar alt={label} avatar={pluginHelpers.getPluginAvatar(tool.meta)} size={20} />
      );

      return {
        description,
        icon,
        key: tool.identifier,
        label,
        metadata: createMetadata(),
        onSelect: (editor: IEditor) => {
          if (!canEdit) return;

          toggleAgentPlugin(tool.identifier, true);
          editor.dispatchCommand(INSERT_MENTION_COMMAND, {
            label,
            metadata: createMetadata() as unknown as Record<string, unknown>,
          });
        },
      };
    });
  }, [canEdit, installedTools, toggleAgentPlugin]);

  const loadItems = useCallback(
    async (
      search: { leadOffset: number; matchingString: string; replaceableString: string } | null,
    ) => {
      const query = search?.matchingString?.toLowerCase() || '';

      if (!query) return baseItems;

      return baseItems.filter((item) => {
        const label = typeof item.label === 'string' ? item.label.toLowerCase() : '';
        const desc = item.description?.toLowerCase() || '';
        const key = typeof item.key === 'string' ? item.key.toLowerCase() : '';

        return label.includes(query) || desc.includes(query) || key.includes(query);
      });
    },
    [baseItems],
  );

  const mentionMarkdownWriter = useCallback((mention: any) => {
    // These names are written into the system prompt — they must match the tool
    // names the same deployment sends to the model.
    applyToolNameMaxLength();
    const metadata = (mention?.metadata || {}) as MentionMetadata;
    const pluginId = metadata.pluginIdentifier || metadata.identifier;
    const state = useToolStore.getState();
    const manifest = pluginId ? toolSelectors.getManifestById(pluginId)(state) : undefined;

    if (metadata.type === 'api') {
      const apiName = resolveApiName(metadata, manifest, pluginId, mention?.label);
      const apiDescription = resolveApiDescription(metadata, manifest, pluginId, apiName);

      if (!apiName) return mention?.getTextContent?.() || '';

      return `\n${apiPrompt({ desc: apiDescription, name: apiName })}\n`;
    }

    const apis =
      metadata.apis?.length && metadata.apis.length > 0
        ? metadata.apis
        : buildApiList(pluginId || manifest?.identifier || '', manifest);

    const name =
      metadata.label ||
      pluginHelpers.getPluginTitle(manifest?.meta) ||
      pluginId ||
      mention?.label ||
      '';

    const instructions = resolveInstructions(metadata, manifest, metadata.description);

    const prompt = toolPrompt({
      apis: apis || [],
      identifier: pluginId || '',
      name,
      systemRole: instructions,
    });

    return `\n${prompt}\n`;
  }, []);

  return useMemo(
    () => ({
      fuseOptions: { keys: ['key', 'label', 'description'], threshold: 0.4 },
      items: loadItems,
      markdownWriter: mentionMarkdownWriter,
      renderComp: MentionDropdown,
    }),
    [loadItems, mentionMarkdownWriter],
  );
};

export default useMentionOptions;
