'use client';

import {
  ToolResultFields,
  ToolResultList,
  ToolResultRow,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import { Flexbox, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ArrowRight } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import ToolTag from '@/features/ToolTag';

/** A prompt can run to pages. The tools below it have to stay in sight. */
const SYSTEM_ROLE_MAX_HEIGHT = 160;

export interface AgentConfigSectionsProps {
  agentId?: string;
  /** The prompt is still being written. */
  animated?: boolean;
  avatar?: string | null;
  backgroundColor?: string | null;
  description?: string | null;
  model?: string;
  /** Opens the agent. */
  onClick?: () => void;
  plugins?: string[];
  provider?: string;
  /** What the agent does, beside its name. */
  role?: string;
  speakingStyle?: string;
  systemRole?: string;
  tags?: string[];
  title?: string | null;
}

/**
 * An agent, as sections of a `ToolResult`: who it is, its model, its prompt,
 * then what it can use. Created, read and updated look alike.
 */
export const AgentConfigSections = memo<AgentConfigSectionsProps>(
  ({
    agentId,
    animated,
    avatar,
    backgroundColor,
    description,
    model,
    onClick,
    plugins,
    provider,
    role,
    speakingStyle,
    systemRole,
    tags,
    title,
  }) => {
    const { t } = useTranslation('plugin');
    // While it is written the name may come last: "Untitled" would be wrong by then.
    const showIdentity = !!title || (!!avatar && !animated);
    const name = title || t('toolResult.agent.untitled');

    return (
      <>
        {showIdentity && (
          <ToolResultList>
            <ToolResultRow
              description={description}
              trailingIcon={onClick && ArrowRight}
              icon={
                <AgentAvatar
                  agentId={agentId}
                  avatar={avatar}
                  background={backgroundColor || cssVar.colorBgContainer}
                  shape={'square'}
                  size={32}
                  title={title || undefined}
                />
              }
              title={
                role ? (
                  <>
                    {name}
                    <Text
                      as={'span'}
                      fontSize={12}
                      style={{ marginInlineStart: 6 }}
                      type={'secondary'}
                    >
                      {role}
                    </Text>
                  </>
                ) : (
                  name
                )
              }
              onClick={onClick}
            />
          </ToolResultList>
        )}
        <ToolResultFields
          items={[
            {
              label: t('toolResult.agent.description'),
              value: !showIdentity && description,
            },
            {
              label: t('toolResult.agent.model'),
              value: [provider, model].filter(Boolean).join('/'),
            },
            {
              label: t('toolResult.agent.speakingStyle'),
              value: speakingStyle,
            },
          ]}
        />
        {systemRole && (
          <ToolResultText
            animated={animated}
            follow={animated}
            label={t('toolResult.agent.systemRole')}
            maxHeight={SYSTEM_ROLE_MAX_HEIGHT}
          >
            {systemRole}
          </ToolResultText>
        )}
        <ToolResultFields
          items={[
            {
              label: t('toolResult.agent.plugins'),
              value: !!plugins?.length && (
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={12}
                  style={{ minHeight: 22 }}
                  wrap={'wrap'}
                >
                  {plugins.map((plugin) => (
                    <ToolTag identifier={plugin} key={plugin} variant={'compact'} />
                  ))}
                </Flexbox>
              ),
            },
            {
              label: t('toolResult.agent.tags'),
              value: !!tags?.length && (
                <Flexbox horizontal gap={4} wrap={'wrap'}>
                  {tags.map((tag) => (
                    <Tag key={tag}>{tag}</Tag>
                  ))}
                </Flexbox>
              ),
            },
          ]}
        />
      </>
    );
  },
);

AgentConfigSections.displayName = 'AgentConfigSections';
