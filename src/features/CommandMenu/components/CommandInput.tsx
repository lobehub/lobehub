import { agentDisplayName } from '@lobechat/types';
import { Icon, Spin, Tag } from '@lobehub/ui';
import { Command } from 'cmdk';
import { ArrowLeft, SearchIcon } from 'lucide-react';
import { memo, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import { useCommandMenuContext } from '../CommandMenuContext';
import { styles } from '../styles';

interface CommandInputProps {
  inputRef: RefObject<HTMLInputElement | null>;
  isValidating?: boolean;
  onBack: () => void;
  onInputChange: (value: string) => void;
  onTypeFilterChange: () => void;
}

const CommandInput = memo<CommandInputProps>(
  ({ inputRef, isValidating, onBack, onInputChange, onTypeFilterChange }) => {
    const { t } = useTranslation('common');

    const {
      activeAgentId,
      clearAgentScope,
      launchMode,
      menuContext,
      pages,
      search,
      setSearch,
      selectedAgent,
      setSelectedAgent,
    } = useCommandMenuContext();

    const activeAgentMeta = useAgentStore((s) =>
      activeAgentId ? agentSelectors.getAgentMetaById(activeAgentId)(s) : undefined,
    );

    const hasPages = pages.length > 0;
    const hasSelectedAgent = !!selectedAgent;
    const hasActiveAgent = !!activeAgentId && menuContext === 'agent';
    const agentName = agentDisplayName(activeAgentMeta, t('defaultAgent'));

    const getPlaceholder = () => {
      if (hasSelectedAgent) {
        return t('cmdk.askAgentPlaceholder', { agent: agentDisplayName(selectedAgent) });
      }
      if (launchMode === 'search' && hasActiveAgent) {
        return t('cmdk.searchInAgentPlaceholder', { agent: agentName });
      }
      return t('cmdk.searchPlaceholder');
    };

    return (
      <div className={styles.inputWrapper}>
        {hasPages && !hasSelectedAgent ? (
          <Tag
            className={styles.backTag}
            icon={<ArrowLeft size={ICON_SIZE.xs} />}
            onClick={onBack}
            onMouseDown={(event) => event.preventDefault()}
          />
        ) : isValidating ? (
          <Spin size="small" style={{ flexShrink: 0 }} />
        ) : (
          <Icon className={styles.icon} icon={SearchIcon} size={ICON_SIZE.sm} />
        )}

        {hasActiveAgent && !hasPages && !hasSelectedAgent && (
          <Tag
            closable
            className={styles.contextTag}
            style={{ flexShrink: 0 }}
            icon={
              <AgentAvatar
                agentId={activeAgentId}
                avatar={activeAgentMeta?.avatar}
                background={activeAgentMeta?.backgroundColor}
                name={agentName}
                shape="square"
                size={14}
              />
            }
            onMouseDown={(event) => event.preventDefault()}
            onClose={() => {
              onTypeFilterChange();
              clearAgentScope();
              inputRef.current?.focus();
            }}
          >
            {agentName}
          </Tag>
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

        <Tag style={{ flexShrink: 0 }}>{t('cmdk.keyboard.ESC')}</Tag>
      </div>
    );
  },
);

CommandInput.displayName = 'CommandInput';

export default CommandInput;
