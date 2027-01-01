import { DEFAULT_INBOX_TITLE } from '@lobechat/const';
import {
  agentDisplayName,
  type ConversationContext,
  getOptedInPluginIds,
  type UIChatMessage,
} from '@lobechat/types';
import { Flexbox, Markdown, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import AgentAvatar from '@/components/AgentAvatar';
import { ProductLogo } from '@/components/Branding';
import { ModelTag } from '@/components/LobeIcons';
import PluginTag from '@/features/PluginTag';
import { filterToolIds } from '@/helpers/toolFilters';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { sx } from '@/styles/sx';

import pkg from '../../../../package.json';
import { containerFallback, containerStyles } from '../style';
import ChatList from './ChatList';
import { resolveHeaderAvatar } from './resolveHeaderAvatar';
import { backgroundImageStyle, fallback, styles } from './style';
import { type FieldType } from './type';
import { WidthMode } from './type';

interface PreviewProps extends FieldType {
  context: ConversationContext;
  headerAgentId?: string | null;
  messages: UIChatMessage[];
  previewId?: string;
  title?: string;
}

const Preview = memo<PreviewProps>(
  ({
    context,
    headerAgentId,
    messages,
    previewId = 'preview',
    title,
    withPluginInfo,
    withSystemRole,
    withBackground,
    withFooter,
    widthMode,
  }) => {
    const [
      activeAgentId,
      currentModel,
      currentPlugins,
      systemRole,
      isInbox,
      currentTitle,
      currentAvatar,
      currentBackgroundColor,
      headerMeta,
      headerModel,
      headerPlugins,
      isHeaderInbox,
    ] = useAgentStore((s) => {
      const resolvedHeaderAgentId =
        headerAgentId && s.agentMap[headerAgentId] ? headerAgentId : undefined;

      return [
        s.activeAgentId,
        agentSelectors.currentAgentModel(s),
        filterToolIds(getOptedInPluginIds(agentSelectors.currentAgentConfig(s)?.plugins)),
        resolvedHeaderAgentId
          ? agentByIdSelectors.getAgentSystemRoleById(resolvedHeaderAgentId)(s)
          : agentSelectors.currentAgentSystemRole(s),
        builtinAgentSelectors.isInboxAgent(s),
        agentSelectors.currentAgentDisplayName(s),
        agentSelectors.currentAgentAvatar(s),
        agentSelectors.currentAgentBackgroundColor(s),
        resolvedHeaderAgentId
          ? agentSelectors.getAgentMetaById(resolvedHeaderAgentId)(s)
          : undefined,
        resolvedHeaderAgentId
          ? agentByIdSelectors.getAgentModelById(resolvedHeaderAgentId)(s)
          : undefined,
        resolvedHeaderAgentId
          ? filterToolIds(
              getOptedInPluginIds(
                agentSelectors.getAgentConfigById(resolvedHeaderAgentId)(s)?.plugins,
              ),
            )
          : undefined,
        resolvedHeaderAgentId
          ? builtinAgentSelectors.inboxAgentId(s) === resolvedHeaderAgentId
          : undefined,
      ];
    });

    const displayTitle =
      agentDisplayName(headerMeta) ||
      title ||
      (headerMeta ? undefined : currentTitle) ||
      ((isHeaderInbox ?? isInbox) ? DEFAULT_INBOX_TITLE : undefined);
    const resolvedAgentId = (headerMeta && headerAgentId) || activeAgentId;
    const displayAvatar = resolveHeaderAvatar(headerMeta, currentAvatar);
    const displayBackgroundColor = headerMeta?.backgroundColor || currentBackgroundColor;
    const displayModel = headerModel || currentModel;
    const displayPlugins = headerPlugins || currentPlugins;

    return (
      <div
        {...sx(
          containerStyles.preview,
          widthMode === WidthMode.Narrow
            ? containerStyles.previewNarrow
            : containerStyles.previewWide,
          containerFallback.preview,
        )}
      >
        <div
          {...(withBackground ? sx(styles.background, backgroundImageStyle) : undefined)}
          id={previewId}
        >
          <Flexbox
            gap={16}
            className={
              stylex.props(styles.container, withBackground && styles.container_withBackground_true)
                .className
            }
          >
            <div {...stylex.props(styles.header)}>
              <Flexbox horizontal align={'center'} gap={12}>
                <AgentAvatar
                  agentId={resolvedAgentId}
                  avatar={displayAvatar}
                  background={displayBackgroundColor}
                  name={displayTitle}
                  size={28}
                  title={displayTitle ?? undefined}
                />
                <Text strong fontSize={16}>
                  {displayTitle}
                </Text>
                <Flexbox horizontal gap={4}>
                  <ModelTag model={displayModel} />
                  {withPluginInfo && displayPlugins?.length > 0 && (
                    <PluginTag plugins={displayPlugins} />
                  )}
                </Flexbox>
              </Flexbox>
              {withSystemRole && systemRole && (
                <div {...sx(styles.role, fallback.role)}>
                  <Markdown variant={'chat'}>{systemRole}</Markdown>
                </div>
              )}
            </div>
            <ChatList context={context} ids={[]} messages={messages} />
            {withFooter ? (
              <Flexbox align={'center'} className={stylex.props(styles.footer).className} gap={4}>
                <ProductLogo type={'combine'} />
                <div {...stylex.props(styles.url)}>{pkg.homepage}</div>
              </Flexbox>
            ) : (
              <div />
            )}
          </Flexbox>
        </div>
      </div>
    );
  },
);

export default Preview;
