'use client';

import { getHeterogeneousTypeLabel } from '@lobechat/heterogeneous-agents';
import type { ListHeterogeneousAgentModelsParams } from '@lobechat/types';
import { HETEROGENEOUS_AGENT_DEFAULT_SELECTION } from '@lobechat/types';
import {
  ActionIcon,
  Button,
  DropdownMenuGroup,
  DropdownMenuGroupLabel,
  DropdownMenuHeader,
  DropdownMenuItem,
  DropdownMenuItemContent,
  DropdownMenuItemDesc,
  DropdownMenuItemExtra,
  DropdownMenuItemLabel,
  DropdownMenuItemLabelGroup,
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuRoot,
  DropdownMenuScrollViewport,
  DropdownMenuSubmenuArrow,
  DropdownMenuSubmenuRoot,
  DropdownMenuSubmenuTrigger,
  DropdownMenuTrigger,
  Icon,
  Input,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  ChevronDownIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
} from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { densityTokens, sidebarRow } from '@/styles/density.stylex';

import { routedTextStyles } from '../../components/routedText';
import { useMenuContentLifecycle } from '../useMenuContentLifecycle';
import { getDefaultModelName, getModelLabel, getModelOptionDescription } from './labels';
import { useModelCatalogView } from './useModelCatalogView';
import { useTargetModelCatalog } from './useTargetModelCatalog';

const spin = stylex.keyframes({ to: { transform: 'rotate(360deg)' } });

const styles = stylex.create({
  check: { flex: 'none', color: cssVar.colorPrimary },
  empty: {
    paddingBlock: '24px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    textAlign: 'center',
  },
  groupLabel: { textTransform: 'none', letterSpacing: 'normal' },
  item: { minHeight: sidebarRow.listRowHeight },
  popup: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    width: '340px',
    maxHeight: '430px',
  },
  search: { display: 'flex', gap: '8px', alignItems: 'center', paddingBlock: '6px' },
  spinning: {
    animationName: spin,
    animationDuration: '0.8s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  stale: { color: cssVar.colorWarning },
  submenuMeta: {
    overflow: 'hidden',
    maxWidth: '150px',
    fontFamily: 'inherit',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  trigger: {
    cursor: 'pointer',
    display: 'flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',
    height: '28px',
    paddingInline: '8px',
    borderRadius: '6px',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillSecondary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  triggerDisabled: { cursor: 'not-allowed', opacity: 0.5 },
  triggerLabel: { whiteSpace: 'nowrap' },
});

const getCatalogErrorKey = (name: string) => {
  switch (name) {
    case 'auth_required': {
      return 'heteroAgent.cliModel.antigravityAuthRequired';
    }
    case 'cli_not_found': {
      return 'heteroAgent.cliModel.cliNotFound';
    }
    case 'device_unavailable': {
      return 'heteroAgent.cliModel.targetUnavailable';
    }
    case 'timeout': {
      return 'heteroAgent.cliModel.timeout';
    }
    case 'unsupported_client': {
      return 'heteroAgent.cliModel.unsupportedClient';
    }
    case 'unsupported_configuration': {
      return 'heteroAgent.cliModel.unsupportedConfiguration';
    }
    default: {
      return 'heteroAgent.cliModel.error';
    }
  }
};

interface ModelCatalogSelectorProps {
  agentId?: string;
  /** Secondary line under the submenu label, e.g. where the current model comes from. */
  desc?: string;
  disabled: boolean;
  model: string;
  onSelect: (model: string) => void;
  permissionReason?: string;
  type: ListHeterogeneousAgentModelsParams['type'];
  variant?: 'standalone' | 'submenu';
}

export const ModelCatalogSelector = memo<ModelCatalogSelectorProps>(
  ({
    agentId,
    desc,
    disabled,
    model,
    onSelect,
    permissionReason,
    type,
    variant = 'standalone',
  }) => {
    const { t } = useTranslation('chat');
    const agentName = getHeterogeneousTypeLabel(type) ?? type;
    const [search, setSearch] = useState('');
    const {
      deferSelection: handleSelect,
      handleOpenChange,
      handleOpenChangeComplete: completeOpenChange,
      open,
    } = useMenuContentLifecycle(onSelect);
    const currentModel =
      model && model !== HETEROGENEOUS_AGENT_DEFAULT_SELECTION
        ? model
        : HETEROGENEOUS_AGENT_DEFAULT_SELECTION;
    const { data, error, isLoading, isValidating, mutate, targetReady } = useTargetModelCatalog({
      agentId,
      open,
      type,
    });

    const { groups, rows, selectedIsStale } = useModelCatalogView({
      currentModel,
      data,
      savedLabel: t('heteroAgent.cliModel.saved'),
      search,
    });

    // The persisted id can be an opaque tuple (DeepSeek Harness). Show the
    // catalog label when it is loaded, otherwise derive a readable name.
    // "Default" names the model the CLI routes it to once the catalog says.
    const defaultModelName = getDefaultModelName(
      data?.models,
      t('heteroAgent.modelSelector.default'),
    );
    // Named: the routed model in the holographic film, "Default" left to the description.
    const defaultOptionLabel = defaultModelName ?? t('heteroAgent.modelSelector.default');
    const resolvedModelLabel =
      currentModel === HETEROGENEOUS_AGENT_DEFAULT_SELECTION
        ? defaultOptionLabel
        : (data?.models.find((item) => item.id === currentModel)?.label ??
          getModelLabel(currentModel, t('heteroAgent.modelSelector.default')));
    const standaloneTriggerLabel =
      currentModel === HETEROGENEOUS_AGENT_DEFAULT_SELECTION
        ? (defaultModelName ?? t('heteroAgent.modelSelector.defaultModel'))
        : resolvedModelLabel;

    const handleOpenChangeComplete = useCallback(
      (nextOpen: boolean) => {
        completeOpenChange(nextOpen);
        if (!nextOpen) setSearch('');
      },
      [completeOpenChange],
    );

    const trigger = (
      <div
        {...stylex.props(styles.trigger, disabled && styles.triggerDisabled)}
        aria-label={t('heteroAgent.cliModel.ariaLabel', {
          name: agentName,
          model: resolvedModelLabel,
        })}
      >
        <span
          {...stylex.props(
            styles.triggerLabel,
            currentModel === HETEROGENEOUS_AGENT_DEFAULT_SELECTION &&
              !!defaultModelName &&
              routedTextStyles.routed,
          )}
        >
          {standaloneTriggerLabel}
        </span>
        <Icon icon={ChevronDownIcon} />
      </div>
    );

    if (disabled) {
      return (
        <Tooltip title={permissionReason}>
          <div>{trigger}</div>
        </Tooltip>
      );
    }

    const handleModelSelect = variant === 'submenu' ? onSelect : handleSelect;
    const closeOnSelect = variant !== 'submenu';
    const menu = (
      <>
        <DropdownMenuHeader className={stylex.props(styles.search).className}>
          <Input
            autoFocus
            placeholder={t('heteroAgent.cliModel.search')}
            prefix={<Icon icon={SearchIcon} />}
            size="small"
            value={search}
            variant="borderless"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
          />
          <ActionIcon
            aria-label={t('heteroAgent.cliModel.reload')}
            className={isValidating ? stylex.props(styles.spinning).className : undefined}
            disabled={!targetReady || isValidating}
            icon={isValidating ? LoaderCircleIcon : RefreshCwIcon}
            size="small"
            title={t('heteroAgent.cliModel.reload')}
            onClick={() => void mutate()}
          />
        </DropdownMenuHeader>
        <DropdownMenuScrollViewport>
          <DropdownMenuItem
            className={stylex.props(styles.item).className}
            closeOnClick={closeOnSelect}
            onClick={() => handleModelSelect(HETEROGENEOUS_AGENT_DEFAULT_SELECTION)}
          >
            <DropdownMenuItemContent>
              <DropdownMenuItemLabelGroup>
                <DropdownMenuItemLabel
                  className={
                    defaultModelName ? stylex.props(routedTextStyles.routed).className : undefined
                  }
                >
                  {defaultOptionLabel}
                </DropdownMenuItemLabel>
                <DropdownMenuItemDesc>
                  {t('heteroAgent.cliModel.defaultDesc', { name: agentName })}
                </DropdownMenuItemDesc>
              </DropdownMenuItemLabelGroup>
              {currentModel === HETEROGENEOUS_AGENT_DEFAULT_SELECTION && (
                <DropdownMenuItemExtra className={stylex.props(styles.check).className}>
                  <Icon icon={CheckIcon} size={ICON_SIZE.sm} />
                </DropdownMenuItemExtra>
              )}
            </DropdownMenuItemContent>
          </DropdownMenuItem>

          {isLoading && !data && (
            <div {...stylex.props(styles.empty)}>
              {t('heteroAgent.cliModel.loading', { name: agentName })}
            </div>
          )}
          {!targetReady && (
            <div {...stylex.props(styles.empty)}>{t('heteroAgent.cliModel.targetUnavailable')}</div>
          )}
          {error && (
            <div {...stylex.props(styles.empty)}>
              {t(getCatalogErrorKey(error.name))}
              <br />
              <Button variant="ghost" onClick={() => void mutate()}>
                {t('heteroAgent.cliModel.retry')}
              </Button>
            </div>
          )}
          {data && !error && rows.length === 0 && (
            <div {...stylex.props(styles.empty)}>
              {search.trim()
                ? t('heteroAgent.cliModel.noMatch')
                : t('heteroAgent.cliModel.empty', { name: agentName })}
            </div>
          )}
          {Object.entries(groups).map(([providerId, models]) => (
            <DropdownMenuGroup key={providerId}>
              <DropdownMenuGroupLabel className={stylex.props(styles.groupLabel).className}>
                {getHeterogeneousTypeLabel(providerId) ?? providerId}
              </DropdownMenuGroupLabel>
              {models.map((item) => {
                const isStale = selectedIsStale && item.id === currentModel;

                return (
                  <DropdownMenuItem
                    className={stylex.props(styles.item).className}
                    closeOnClick={closeOnSelect}
                    key={item.id}
                    onClick={() => handleModelSelect(item.id)}
                  >
                    <DropdownMenuItemContent>
                      <DropdownMenuItemLabelGroup>
                        <DropdownMenuItemLabel>{item.label ?? item.modelId}</DropdownMenuItemLabel>
                        <DropdownMenuItemDesc
                          className={isStale ? stylex.props(styles.stale).className : undefined}
                        >
                          {getModelOptionDescription(item.id)}
                          {isStale ? ` · ${t('heteroAgent.cliModel.stale')}` : ''}
                        </DropdownMenuItemDesc>
                      </DropdownMenuItemLabelGroup>
                      {item.id === currentModel && (
                        <DropdownMenuItemExtra className={stylex.props(styles.check).className}>
                          <Icon icon={CheckIcon} size={ICON_SIZE.sm} />
                        </DropdownMenuItemExtra>
                      )}
                    </DropdownMenuItemContent>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuScrollViewport>
      </>
    );

    if (variant === 'submenu') {
      return (
        <DropdownMenuSubmenuRoot
          open={open}
          onOpenChange={handleOpenChange}
          onOpenChangeComplete={handleOpenChangeComplete}
        >
          <DropdownMenuSubmenuTrigger label={t('heteroAgent.modelSelector.model')}>
            <DropdownMenuItemContent>
              {desc ? (
                <DropdownMenuItemLabelGroup>
                  <DropdownMenuItemLabel>
                    {t('heteroAgent.modelSelector.model')}
                  </DropdownMenuItemLabel>
                  <DropdownMenuItemDesc>{desc}</DropdownMenuItemDesc>
                </DropdownMenuItemLabelGroup>
              ) : (
                <DropdownMenuItemLabel>
                  {t('heteroAgent.modelSelector.model')}
                </DropdownMenuItemLabel>
              )}
              <DropdownMenuItemExtra className={stylex.props(styles.submenuMeta).className}>
                {resolvedModelLabel}
              </DropdownMenuItemExtra>
              <DropdownMenuSubmenuArrow />
            </DropdownMenuItemContent>
          </DropdownMenuSubmenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuPositioner alignOffset={-4} anchor={null} placement="right" sideOffset={8}>
              <DropdownMenuPopup
                className={stylex.props(styles.popup).className}
                data-has-header=""
              >
                {menu}
              </DropdownMenuPopup>
            </DropdownMenuPositioner>
          </DropdownMenuPortal>
        </DropdownMenuSubmenuRoot>
      );
    }

    return (
      <DropdownMenuRoot
        open={open}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
      >
        <DropdownMenuTrigger nativeButton={false}>{trigger}</DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuPositioner placement="topLeft" sideOffset={8}>
            <DropdownMenuPopup className={stylex.props(styles.popup).className} data-has-header="">
              {menu}
            </DropdownMenuPopup>
          </DropdownMenuPositioner>
        </DropdownMenuPortal>
      </DropdownMenuRoot>
    );
  },
);

ModelCatalogSelector.displayName = 'ModelCatalogSelector';
