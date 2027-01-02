import { ICON_SIZE } from '@lobechat/const/iconSize';
import { type FavoriteModel, favoriteModelKey } from '@lobechat/types';
import { Center, cssVar, Flexbox, Icon, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { StarIcon } from 'lucide-react';
import {
  type ComponentType,
  type FC,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { useBusinessModelPricing } from '@/business/client/hooks/useBusinessModelPricing';
import { useBusinessModelRating } from '@/business/client/hooks/useBusinessModelRating';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useEnabledChatModels } from '@/hooks/useEnabledChatModels';
import { useSingleton } from '@/hooks/useSingleton';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useUserStore } from '@/store/user';
import { preferenceSelectors } from '@/store/user/selectors';
import type { EnabledProviderWithModels } from '@/types/aiProvider';
import { filterHiddenModels } from '@/utils/filterHiddenModels';

import { FOOTER_HEIGHT, ITEM_HEIGHT, MAX_PANEL_HEIGHT, TOOLBAR_HEIGHT } from '../../const';
import {
  FAVORITES_TAB,
  resolveListGuardOptions,
  useBuildListItems,
} from '../../hooks/useBuildListItems';
import { useModelAndProvider } from '../../hooks/useModelAndProvider';
import { usePanelHandlers } from '../../hooks/usePanelHandlers';
import { styles } from '../../styles';
import { getListItemKey, menuKey, resolvePanelHiddenPredicate } from '../../utils';
import type { PricingMode } from '../ModelDetailPanel';
import { ProviderRail } from '../ProviderRail';
import { Toolbar } from '../Toolbar';
import GenerationListItemRenderer from './GenerationListItemRenderer';
import { ListItemRenderer } from './ListItemRenderer';
import { MetaColumnsContext, resolveMetaColumns } from './metaColumns';
import { type RowFavorite } from './ModelRowRender';

interface ListProps {
  /** Muted text shown after the active model's name, e.g. its reasoning effort */
  activeSecondaryText?: string;
  enabledList?: EnabledProviderWithModels[];
  model?: string;
  ModelItemComponent?: ComponentType<any>;
  onModelChange?: (params: { model: string; provider: string }) => Promise<void>;
  onOpenChange?: (open: boolean) => void;
  pricingMode?: PricingMode;
  provider?: string;
}

export const List: FC<ListProps> = ({
  ModelItemComponent,
  activeSecondaryText,
  enabledList: enabledListProp,
  model: modelProp,
  onModelChange: onModelChangeProp,
  onOpenChange,
  pricingMode,
  provider: providerProp,
}) => {
  const [searchKeyword, setSearchKeyword] = useState('');
  /**
   * The rail tab picked while this panel is open; until then the list opens on the tab picked last
   * time, saved across opens.
   */
  const [pickedProvider, setPickedProvider] = useState<string>();
  const lastPickedTab = useGlobalStore(systemStatusSelectors.modelSwitchPanelTab);
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const listId = useId();
  const { t: tCommon } = useTranslation('common');
  const { t } = useTranslation('components');
  const newLabel = tCommon('new');
  const {
    featuredModels,
    getModelDisabledReason,
    isModelHidden,
    isModelRestricted,
    onBeforeModelSelect,
    onRestrictedModelClick,
    restrictedBadgeLabel,
    sortModelLast,
  } = useBusinessModelListGuard();
  const proLabel = tCommon('pro');
  const getRestrictedLabel = useCallback(
    (modelId: string, providerId: string) =>
      restrictedBadgeLabel?.(modelId, providerId) ?? proLabel,
    [proLabel, restrictedBadgeLabel],
  );

  const chatEnabledList = useEnabledChatModels();
  const isHiddenInPanel = useMemo(
    () => resolvePanelHiddenPredicate(isModelHidden, getModelDisabledReason),
    [getModelDisabledReason, isModelHidden],
  );
  const enabledList = useMemo(
    () => filterHiddenModels(enabledListProp ?? chatEnabledList, isHiddenInPanel),
    [chatEnabledList, enabledListProp, isHiddenInPanel],
  );
  const { model, provider } = useModelAndProvider(modelProp, providerProp);
  const storedFavorites = useUserStore(preferenceSelectors.favoriteModels);
  const setFavoriteModel = useUserStore((s) => s.setFavoriteModel);
  // Generation lists render the host's own row component, which has no star, so they get no
  // Favorites tab either.
  const favoriteModels = ModelItemComponent ? undefined : storedFavorites;
  const { handleModelChange, handleClose } = usePanelHandlers({
    onModelChange: onModelChangeProp,
    onOpenChange,
  });
  // Generation lists (image, video, music) are the only ones rendered with their own row
  // component.
  const {
    activeProvider,
    hasFavoritesTab,
    items: listItems,
    providers,
    favoritesEmpty,
  } = useBuildListItems(enabledList, {
    currentProvider: provider,
    favoriteModels,
    featuredModels: resolveListGuardOptions(!!ModelItemComponent, featuredModels),
    lastProvider: lastPickedTab,
    provider: pickedProvider,
    searchKeyword,
    sortModelLast,
  });

  const resolvePricing = useBusinessModelPricing();
  const resolveRating = useBusinessModelRating();
  const metaColumns = useMemo(
    () => resolveMetaColumns(listItems, resolvePricing, resolveRating),
    [listItems, resolvePricing, resolveRating],
  );

  const panelHeight = useMemo(
    () =>
      enabledList.length === 0
        ? TOOLBAR_HEIGHT + ITEM_HEIGHT['no-provider'] + FOOTER_HEIGHT
        : MAX_PANEL_HEIGHT,
    [enabledList.length],
  );

  const activeKey = menuKey(provider, model);

  // Set initial scroll position to keep active model centered
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeNodeRef = useRef<HTMLDivElement | null>(null);
  const hasInitializedPositionRef = useRef(false);

  const activeItemRef = useCallback((node: HTMLDivElement | null) => {
    activeNodeRef.current = node;
  }, []);

  const listHeight = panelHeight - TOOLBAR_HEIGHT - FOOTER_HEIGHT;

  const scrollListeners = useSingleton(() => new Set<() => void>());
  const subscribeScroll = useCallback(
    (cb: () => void) => {
      scrollListeners.add(cb);
      return () => {
        scrollListeners.delete(cb);
      };
    },
    [scrollListeners],
  );
  const handleListScroll = useCallback(() => {
    scrollListeners.forEach((cb) => cb());
  }, [scrollListeners]);

  useLayoutEffect(() => {
    if (hasInitializedPositionRef.current) return;

    const container = listRef.current;
    const activeNode = activeNodeRef.current;
    if (!container || !activeNode) return;

    const targetScrollTop =
      activeNode.offsetTop - (container.clientHeight - activeNode.offsetHeight) / 2;
    container.scrollTop = Math.max(0, targetScrollTop);
    hasInitializedPositionRef.current = true;
  }, [listHeight, activeKey]);

  const handleProviderChange = useCallback(
    (providerId: string) => {
      setPickedProvider(providerId);
      updateSystemStatus({ modelSwitchPanelTab: providerId });
      // A provider pick browses that provider, so it leaves the search that spanned all of them.
      setSearchKeyword('');
      if (listRef.current) listRef.current.scrollTop = 0;
    },
    [updateSystemStatus],
  );

  const favoriteKeys = useMemo(
    () => new Set(favoriteModels?.map((item) => favoriteModelKey(item.provider, item.model))),
    [favoriteModels],
  );
  const toggleFavorite = useCallback(
    async (item: FavoriteModel, favorite: boolean) => {
      // Pin the tab the panel opened on, so taking back the last star of the default Favorites
      // tab leaves its empty state in place instead of switching to a provider under the cursor.
      if (!pickedProvider && !searchKeyword) setPickedProvider(activeProvider);
      try {
        await setFavoriteModel(item, favorite);
      } catch (error) {
        console.error('[ModelSwitchPanel] favorite save failed', error);
        toast.error(t('ModelSwitchPanel.favoriteSaveFailed'));
      }
    },
    [activeProvider, pickedProvider, searchKeyword, setFavoriteModel, t],
  );
  const inFavoritesTab = activeProvider === FAVORITES_TAB;

  const navigate = useWorkspaceAwareNavigate();
  // Favorites is a rail tab, not a provider: it falls back to the all-providers settings page.
  const handleOpenSettings = useCallback(() => {
    handleClose();
    navigate(
      urlJoin('/settings/provider', !activeProvider || inFavoritesTab ? 'all' : activeProvider),
    );
  }, [activeProvider, handleClose, inFavoritesTab, navigate]);
  /** Rows name their provider only when the stars come from more than one. */
  const favoritesMixProviders = useMemo(
    () =>
      inFavoritesTab &&
      new Set(
        listItems.map((item) =>
          item.type === 'featured-model-item'
            ? item.provider.id
            : item.type === 'no-provider'
              ? ''
              : item.data.providers[0]?.id,
        ),
      ).size > 1,
    [inFavoritesTab, listItems],
  );
  const getRowFavorite = useCallback(
    (modelId: string, providerId: string): RowFavorite | undefined => {
      if (!favoriteModels) return;
      const favorite = favoriteKeys.has(favoriteModelKey(providerId, modelId));

      return {
        favorite,
        inFavoritesTab,
        provider: favoritesMixProviders
          ? providers.find((item) => item.id === providerId)
          : undefined,
        onToggle: () => void toggleFavorite({ model: modelId, provider: providerId }, !favorite),
      };
    },
    [
      favoriteKeys,
      favoriteModels,
      favoritesMixProviders,
      inFavoritesTab,
      providers,
      toggleFavorite,
    ],
  );

  return (
    <Flexbox horizontal flex={1} style={{ minHeight: 0 }}>
      <ProviderRail
        activeProvider={activeProvider}
        panelId={listId}
        providers={providers}
        showFavorites={hasFavoritesTab}
        // A single provider without Favorites leaves nothing to switch between.
        showTabs={providers.length > 1 || hasFavoritesTab}
        onOpenSettings={handleOpenSettings}
        onProviderChange={handleProviderChange}
      />
      <Flexbox flex={1} style={{ minHeight: 0, minWidth: 0 }}>
        <Toolbar searchKeyword={searchKeyword} onSearchKeywordChange={setSearchKeyword} />
        <Flexbox
          className={stylex.props(styles.list).className}
          flex={1}
          id={listId}
          ref={listRef}
          // No fixed height: flex-shrink within the height-capped panel so the list
          // scrolls internally on short viewports while the toolbar stays pinned.
          style={{ minHeight: 0 }}
          onScroll={handleListScroll}
        >
          <MetaColumnsContext value={metaColumns}>
            {listItems.map((item) => {
              const itemKey = getListItemKey(item);
              const isActive =
                (item.type === 'featured-model-item' &&
                  menuKey(item.provider.id, item.model.id) === activeKey) ||
                (item.type === 'model-item-single' &&
                  menuKey(item.data.providers[0].id, item.data.model.id) === activeKey) ||
                (item.type === 'model-item-multiple' &&
                  item.data.providers.some((p) => menuKey(p.id, item.data.model.id) === activeKey));

              const renderItem = (key?: string) =>
                ModelItemComponent ? (
                  <GenerationListItemRenderer
                    ModelItemComponent={ModelItemComponent}
                    activeKey={activeKey}
                    enabledList={enabledList}
                    getDisabledReason={getModelDisabledReason}
                    getRestrictedLabel={getRestrictedLabel}
                    isModelRestricted={isModelRestricted}
                    item={item}
                    key={key}
                    pricingMode={pricingMode}
                    onBeforeModelSelect={onBeforeModelSelect}
                    onClose={handleClose}
                    onModelChange={handleModelChange}
                    onRestrictedModelClick={onRestrictedModelClick}
                  />
                ) : (
                  <ListItemRenderer
                    activeKey={activeKey}
                    activeSecondaryText={activeSecondaryText}
                    getDisabledReason={getModelDisabledReason}
                    getRestrictedLabel={getRestrictedLabel}
                    getRowFavorite={getRowFavorite}
                    isModelRestricted={isModelRestricted}
                    item={item}
                    key={key}
                    newLabel={newLabel}
                    subscribeScroll={subscribeScroll}
                    onBeforeModelSelect={onBeforeModelSelect}
                    onClose={handleClose}
                    onModelChange={handleModelChange}
                    onRestrictedModelClick={onRestrictedModelClick}
                  />
                );

              return isActive ? (
                <div key={itemKey} ref={activeItemRef}>
                  {renderItem()}
                </div>
              ) : (
                renderItem(itemKey)
              );
            })}
          </MetaColumnsContext>
          {inFavoritesTab && favoritesEmpty && (
            <Center
              flex={1}
              gap={8}
              paddingInline={24}
              style={{ color: cssVar.colorTextTertiary, textAlign: 'center' }}
            >
              <Icon icon={StarIcon} size={ICON_SIZE.xl} />
              {t('ModelSwitchPanel.favoritesEmpty')}
            </Center>
          )}
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};
