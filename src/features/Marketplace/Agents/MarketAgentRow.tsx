import { Tag, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDensityTokens } from '@/styles/density';
import type { AssistantMarketSource } from '@/types/discover';

import { catalogRowStyles } from '../Catalog/rowStyles';
import MarketAgentAction from './MarketAgentAction';
import MarketAgentAvatar from './MarketAgentAvatar';
import type { MarketAgentSummary } from './marketAgentCatalog';
import { useOpenAgent } from './useOpenAgent';

const styles = stylex.create({
  author: {
    marginInlineStart: 6,
  },
});

/**
 * One Marketplace Agent: picture, name with its author, blurb, and "+". It opens
 * its page, as does adding it.
 */
const MarketAgentRow = memo<{ agent: MarketAgentSummary; source?: AssistantMarketSource }>(
  ({ agent, source }) => {
    const { t } = useTranslation('discover');
    const openAgent = useOpenAgent(source);
    const open = () => openAgent(agent.id, agent.isGroup);
    const [hovered, setHovered] = useState(false);
    const { fontSize, listIconSize } = useDensityTokens();

    return (
      <div
        {...stylex.props(catalogRowStyles.row)}
        data-agent-type={agent.isGroup ? 'agent-group' : 'agent'}
        data-testid={'assistant-item'}
        onClick={open}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <MarketAgentAvatar
          avatar={agent.avatar}
          followPointer={hovered}
          identifier={agent.id}
          size={listIconSize}
          title={agent.title}
        />
        <span {...stylex.props(catalogRowStyles.text)}>
          <Text ellipsis fontSize={fontSize} weight={500}>
            {agent.title}
            {agent.author && (
              <Text as={'span'} fontSize={12} type={'secondary'} {...stylex.props(styles.author)}>
                {t('marketplaceAgents.by', { name: agent.author })}
              </Text>
            )}
          </Text>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {agent.description || t('marketplaceAgents.noDescription')}
          </Text>
        </span>
        <span
          {...stylex.props(catalogRowStyles.action)}
          onClick={(event) => event.stopPropagation()}
        >
          {agent.isGroup ? (
            <Tag size={'small'}>{t('groupAgents.tag')}</Tag>
          ) : (
            <MarketAgentAction id={agent.id} title={agent.title} onAdded={open} />
          )}
        </span>
      </div>
    );
  },
);

MarketAgentRow.displayName = 'MarketplaceAgentRow';

export default MarketAgentRow;
