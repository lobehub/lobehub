import {
  Icon,
  Input,
  PopoverPopup,
  PopoverPortal,
  PopoverPositioner,
  PopoverRoot,
  PopoverTriggerElement,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, GlobeIcon, SearchIcon } from 'lucide-react';
import {
  memo,
  type MouseEvent,
  type ReactElement,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import { useAgentScopeSearch } from '../hooks/useAgentScopeSearch';
import type { ScopedAgentOption } from '../hooks/useScopedAgents';

const POPUP_POSITIONER_STYLE = { zIndex: 10_000 } as const;
const POPUP_STYLE = {
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 320,
  overflow: 'hidden',
  padding: 0,
  width: 240,
} as const;

const styles = stylex.create({
  checkIcon: {
    display: 'inline-flex',
    flexShrink: 0,
    color: cssVar.colorTextSecondary,
  },
  currentBadge: {
    marginInlineStart: 6,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  divider: {
    height: 1,
    marginBlock: 4,
    marginInline: 4,
    backgroundColor: cssVar.colorBorderSecondary,
  },
  empty: {
    paddingBlock: 20,
    paddingInline: 12,
    fontSize: 13,
    color: cssVar.colorTextTertiary,
    textAlign: 'center',
  },
  list: {
    overflowY: 'auto',
    flex: '1',
    minHeight: 0,
    paddingBlock: 4,
    paddingInline: 4,
  },
  option: {
    cursor: 'pointer',
    userSelect: 'none',
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    minHeight: 32,
    paddingBlock: 6,
    paddingInline: 8,
    borderRadius: 6,
    backgroundColor: 'transparent',
    color: cssVar.colorText,
    fontSize: 13,
    transition: 'background-color 100ms ease',
  },
  optionHighlighted: {
    backgroundColor: cssVar.colorFillTertiary,
  },
  optionIcon: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: 16,
    height: 16,
    color: cssVar.colorTextSecondary,
  },
  optionLabel: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  searchHeader: {
    flexShrink: 0,
    paddingBlock: 6,
    paddingInline: 8,
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});

const keepFocusOnSearchInput = (event: MouseEvent) => {
  event.preventDefault();
};

interface AgentScopeSelectProps {
  activeAgentId: string | undefined;
  agentOptions: readonly ScopedAgentOption[];
  children: ReactElement;
  finalFocusTarget?: () => HTMLElement | false;
  onRestoreFocus: () => void;
  onSelectAgent: (agentId: string | undefined) => void;
  portalContainer?: RefObject<HTMLElement | null>;
}

const AgentScopeSelect = memo<AgentScopeSelectProps>(
  ({
    activeAgentId,
    agentOptions,
    children,
    finalFocusTarget,
    onRestoreFocus,
    onSelectAgent,
    portalContainer,
  }) => {
    const { t } = useTranslation('common');
    const [open, setOpen] = useState(false);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const listId = useId();

    const allAgentsLabel = t('cmdk.filter.scopeAllAgents');
    const searchPlaceholder = t('navPanel.searchAgent');

    const handleSelect = useCallback(
      (agentId: string | undefined) => {
        onSelectAgent(agentId);
        setOpen(false);
      },
      [onSelectAgent],
    );

    const {
      filteredAgents,
      handleSearchChange,
      handleSearchKeyDown,
      highlightedIndex,
      resetQueryState,
      safeHighlightedIndex,
      search,
      setHighlightedIndex,
      showAllOption,
      visibleOptions,
    } = useAgentScopeSearch({
      agentOptions,
      allAgentsLabel,
      onSelect: handleSelect,
    });

    useEffect(() => {
      if (safeHighlightedIndex < 0) return;
      listRef.current
        ?.querySelector(`[data-index="${safeHighlightedIndex}"]`)
        ?.scrollIntoView?.({ block: 'nearest' });
    }, [safeHighlightedIndex]);

    const handleOpenChange = useCallback(
      (nextOpen: boolean) => {
        if (nextOpen) resetQueryState();
        setOpen(nextOpen);
      },
      [resetQueryState],
    );

    const handleOpenChangeComplete = useCallback(
      (nextOpen: boolean) => {
        if (nextOpen) return;
        resetQueryState();
        onRestoreFocus();
      },
      [onRestoreFocus, resetQueryState],
    );

    const activeDescendantId =
      safeHighlightedIndex >= 0 ? `${listId}-option-${safeHighlightedIndex}` : undefined;

    return (
      <PopoverRoot
        modal={false}
        open={open}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
      >
        <PopoverTriggerElement nativeButton>{children}</PopoverTriggerElement>
        <PopoverPortal container={portalContainer?.current ?? undefined}>
          <PopoverPositioner placement="bottomRight" sideOffset={6} style={POPUP_POSITIONER_STYLE}>
            {/*
             * Virtual focus keeps DOM focus on the search input so typing,
             * Arrow navigation, and hovering never steal focus away; stopping
             * propagation keeps keys (including Escape) inside this popover
             * instead of bubbling to cmdk's Command handler.
             */}
            <PopoverPopup
              data-cmdk-dropdown=""
              data-lobe-focus-ring="off"
              data-testid="cmdk-agent-scope-popup"
              finalFocus={finalFocusTarget}
              initialFocus={searchInputRef}
              style={POPUP_STYLE}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <div {...stylex.props(styles.searchHeader)}>
                <Input
                  allowClear
                  aria-activedescendant={activeDescendantId}
                  aria-autocomplete="list"
                  aria-controls={listId}
                  aria-label={searchPlaceholder}
                  data-testid="cmdk-agent-scope-search-input"
                  placeholder={searchPlaceholder}
                  prefix={<Icon color={cssVar.colorTextTertiary} icon={SearchIcon} />}
                  ref={searchInputRef}
                  size="small"
                  style={{ paddingInline: 4 }}
                  value={search}
                  variant="borderless"
                  onChange={(event) => handleSearchChange(event.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  onClear={() => {
                    handleSearchChange('');
                    searchInputRef.current?.focus();
                  }}
                />
              </div>

              <div id={listId} ref={listRef} role="listbox" {...stylex.props(styles.list)}>
                {visibleOptions.length === 0 ? (
                  <div data-testid="cmdk-agent-scope-empty" {...stylex.props(styles.empty)}>
                    {t('navPanel.searchResultEmpty')}
                  </div>
                ) : (
                  <>
                    {showAllOption && (
                      <>
                        <div
                          aria-selected={!activeAgentId}
                          data-index={0}
                          data-option-key="all"
                          id={`${listId}-option-0`}
                          role="option"
                          {...(safeHighlightedIndex === 0 ? { 'data-highlighted': '' } : {})}
                          {...stylex.props(
                            styles.option,
                            safeHighlightedIndex === 0 && styles.optionHighlighted,
                          )}
                          onClick={() => handleSelect(undefined)}
                          onMouseDown={keepFocusOnSearchInput}
                          onMouseMove={() => {
                            if (highlightedIndex !== 0) setHighlightedIndex(0);
                          }}
                        >
                          <span aria-hidden {...stylex.props(styles.optionIcon)}>
                            <Icon icon={GlobeIcon} />
                          </span>
                          <span {...stylex.props(styles.optionLabel)}>{allAgentsLabel}</span>
                          {!activeAgentId && (
                            <span {...stylex.props(styles.checkIcon)}>
                              <Icon icon={CheckIcon} />
                            </span>
                          )}
                        </div>
                        {filteredAgents.length > 0 && (
                          <div role="separator" {...stylex.props(styles.divider)} />
                        )}
                      </>
                    )}

                    {filteredAgents.map((agent, index) => {
                      const optionIndex = showAllOption ? index + 1 : index;
                      const isSelected = activeAgentId === agent.id;
                      const isHighlighted = safeHighlightedIndex === optionIndex;

                      return (
                        <div
                          aria-selected={isSelected}
                          data-index={optionIndex}
                          data-option-key={agent.id}
                          id={`${listId}-option-${optionIndex}`}
                          key={agent.id}
                          role="option"
                          {...(isHighlighted ? { 'data-highlighted': '' } : {})}
                          {...stylex.props(
                            styles.option,
                            isHighlighted && styles.optionHighlighted,
                          )}
                          onClick={() => handleSelect(agent.id)}
                          onMouseDown={keepFocusOnSearchInput}
                          onMouseMove={() => {
                            if (highlightedIndex !== optionIndex) setHighlightedIndex(optionIndex);
                          }}
                        >
                          <span aria-hidden {...stylex.props(styles.optionIcon)}>
                            <AgentAvatar
                              agentId={agent.id}
                              avatar={agent.avatar}
                              background={agent.backgroundColor}
                              name={agent.name}
                              shape="square"
                              size={16}
                            />
                          </span>
                          <span {...stylex.props(styles.optionLabel)}>
                            {agent.name}
                            {agent.isCurrent && (
                              <span {...stylex.props(styles.currentBadge)}>
                                {t('cmdk.filter.currentBadge')}
                              </span>
                            )}
                          </span>
                          {isSelected && (
                            <span {...stylex.props(styles.checkIcon)}>
                              <Icon icon={CheckIcon} />
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </PopoverRoot>
    );
  },
);

AgentScopeSelect.displayName = 'CommandMenuAgentScopeSelect';

export default AgentScopeSelect;
