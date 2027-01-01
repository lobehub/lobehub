import { agentDisplayName } from '@lobechat/types';
import { Icon, Spin, Tag } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Command } from 'cmdk';
import { ArrowLeft, SearchIcon } from 'lucide-react';
import { memo, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';

import { useCommandMenuContext } from '../CommandMenuContext';
import { useScopedAgents } from '../hooks/useScopedAgents';
import { styles } from '../styles';

interface CommandInputProps {
  inputRef: RefObject<HTMLInputElement | null>;
  isValidating?: boolean;
  onBack: () => void;
  onInputChange: (value: string) => void;
}

const CommandInput = memo<CommandInputProps>(
  ({ inputRef, isValidating, onBack, onInputChange }) => {
    const { t } = useTranslation('common');

    const {
      activeAgentId,
      detectedAgentId,
      onClose,
      pages,
      search,
      setSearch,
      selectedAgent,
      setSelectedAgent,
    } = useCommandMenuContext();
    const { activeAgent } = useScopedAgents(activeAgentId, detectedAgentId);

    const hasPages = pages.length > 0;
    const hasSelectedAgent = !!selectedAgent;

    const getPlaceholder = () => {
      if (hasSelectedAgent) {
        return t('cmdk.askAgentPlaceholder', { agent: agentDisplayName(selectedAgent) });
      }
      if (activeAgent) {
        return t('cmdk.searchInAgentPlaceholder', { agent: activeAgent.name });
      }
      return t('cmdk.searchPlaceholder');
    };

    return (
      <div {...stylex.props(styles.inputWrapper)}>
        {hasPages && !hasSelectedAgent ? (
          <Tag
            className={stylex.props(styles.backTag).className}
            icon={<ArrowLeft size={ICON_SIZE.xs} />}
            onClick={onBack}
            onMouseDown={(event) => event.preventDefault()}
          />
        ) : isValidating ? (
          <Spin size="small" style={{ flexShrink: 0 }} />
        ) : (
          <Icon
            className={stylex.props(styles.icon).className}
            icon={SearchIcon}
            size={ICON_SIZE.sm}
          />
        )}

        {hasSelectedAgent && (
          <Tag
            closable
            style={{ flexShrink: 0 }}
            icon={
              <AgentAvatar
                agentId={selectedAgent.id}
                avatar={selectedAgent.avatar}
                name={agentDisplayName(selectedAgent)}
                shape="square"
                size={14}
              />
            }
            onClose={() => setSelectedAgent(undefined)}
            onMouseDown={(event) => event.preventDefault()}
          >
            {agentDisplayName(selectedAgent)}
          </Tag>
        )}

        <Command.Input
          autoFocus
          maxLength={500}
          placeholder={getPlaceholder()}
          ref={inputRef}
          value={search}
          onValueChange={(value) => {
            onInputChange(value);
            setSearch(value);
          }}
        />

        <Tag
          role="button"
          style={{ cursor: 'pointer', flexShrink: 0 }}
          onClick={onClose}
          onMouseDown={(event) => event.preventDefault()}
        >
          {t('cmdk.keyboard.ESC')}
        </Tag>
      </div>
    );
  },
);

CommandInput.displayName = 'CommandInput';

export default CommandInput;
