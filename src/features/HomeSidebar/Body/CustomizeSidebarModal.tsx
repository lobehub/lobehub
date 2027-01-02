'use client';

import {
  closestCenter,
  type CollisionDetection,
  defaultDropAnimationSideEffects,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ActionIcon,
  Button,
  createModal,
  Flexbox,
  Icon,
  type ModalInstance,
  Text,
  Tooltip,
  useModalContext,
} from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import type { LucideIcon } from 'lucide-react';
import { Eye, EyeOff, GripVertical, PinIcon, RotateCcw } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import {
  type BusinessNavItem,
  useBusinessNavItems,
} from '@/business/client/hooks/useBusinessNavItems';
import { getRouteById } from '@/config/routes';
import { ICON_SIZE } from '@/const/iconSize';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useGlobalStore } from '@/store/global';
import { DEFAULT_HOME_SIDEBAR_EXPANDED_KEYS } from '@/store/global/initialState';
import { systemStatusSelectors } from '@/store/global/selectors';
import {
  DEFAULT_SIDEBAR_ITEMS,
  getDefaultHiddenSections,
  MEMORY_SECTION_KEY,
  setSidebarSectionHidden,
  SIDEBAR_ACCORDION_KEYS,
  SKILLS_SECTION_KEY,
} from '@/store/global/selectors/systemStatus';
import { densityTokens } from '@/styles/density.stylex';

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

const ACCORDION_GROUP_ID = 'accordion-group';

export interface SidebarItemConfig {
  alwaysVisible?: boolean;
  /** Icon for an entry with no navigation route to take it from. */
  icon?: LucideIcon;
  id: string;
  /** Pre-localized fallback label when `labelKey` is omitted. */
  label?: string;
  labelKey?: string;
  /** i18n namespace of `labelKey`; defaults to `common`. */
  labelNs?: string;
  routeId?: string;
}

const ALL_SIDEBAR_ITEMS: SidebarItemConfig[] = [
  { id: 'tasks', labelKey: 'tab.goalsAndTasks', labelNs: 'chat', routeId: 'tasks' },
  { id: 'favorites', labelKey: 'favorite.section' },
  { id: 'project', labelKey: 'tab.projects', routeId: 'project' },
  { alwaysVisible: true, id: 'agent', labelKey: 'navPanel.agent' },
  { id: 'channels', labelKey: 'title', labelNs: 'channel' },
  { id: 'recents', labelKey: 'recents' },
  { id: 'image', labelKey: 'tab.generation', routeId: 'image' },
  { icon: SkillsIcon as LucideIcon, id: SKILLS_SECTION_KEY, labelKey: 'tab.skills' },
  { id: MEMORY_SECTION_KEY, labelKey: 'tab.memory', routeId: 'memory' },
  { id: 'community', labelKey: 'tab.marketplace', routeId: 'community' },
  { id: 'resource', labelKey: 'tab.resource', routeId: 'resource' },
];

interface SidebarItemAvailability {
  businessItems?: readonly BusinessNavItem[];
  channelsEnabled?: boolean;
}

const toBusinessSidebarItemConfig = (item: BusinessNavItem): SidebarItemConfig => ({
  icon: item.icon as LucideIcon | undefined,
  id: item.key,
  label: item.title,
  labelKey: item.labelKey,
  labelNs: item.labelNs,
});

export const getAvailableSidebarItems = (
  isWorkspaceMode: boolean,
  { businessItems = [], channelsEnabled = false }: SidebarItemAvailability = {},
): SidebarItemConfig[] => [
  ...businessItems.filter((item) => !item.hidden).map(toBusinessSidebarItemConfig),
  ...ALL_SIDEBAR_ITEMS.filter((item) => {
    if (item.id === 'channels' && !channelsEnabled) return false;
    return true;
  }),
];

export const getSortableSidebarItemIds = (
  isWorkspaceMode: boolean,
  options?: SidebarItemAvailability,
): Set<string> =>
  new Set(getAvailableSidebarItems(isWorkspaceMode, options).map((item) => item.id));

const BASE_ITEM_MAP = new Map(ALL_SIDEBAR_ITEMS.map((item) => [item.id, item]));

const isAccordionKey = (id: string) => SIDEBAR_ACCORDION_KEYS.has(id);

const mergeAvailableSidebarItems = (
  currentItems: string[],
  nextAvailableItems: string[],
  availableItemIds: Set<string>,
): string[] => {
  let nextAvailableIndex = 0;
  const nextItems = currentItems.map((id) => {
    if (!availableItemIds.has(id)) return id;

    return nextAvailableItems[nextAvailableIndex++] ?? id;
  });

  return [...nextItems, ...nextAvailableItems.slice(nextAvailableIndex)];
};

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = stylex.create({
  accordionGroup: {
    marginInline: '-5px',
    padding: '4px',
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  item: {
    height: '40px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    transition: 'background 0.2s ease-in-out',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  itemDragging: { opacity: 0 },
  overlay: {
    height: '40px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
  footer: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '8px',
    paddingBlockStart: densityTokens['--lobe-density-card-padding'],
  },
});

// ---------------------------------------------------------------------------
// SortableItem
// ---------------------------------------------------------------------------

const SortableItem = memo<{
  hiddenSections: string[];
  id: string;
  itemMap: ReadonlyMap<string, SidebarItemConfig>;
  onToggle: (key: string) => void;
}>(({ id, hiddenSections, itemMap, onToggle }) => {
  const { t } = useTranslation(['common', 'channel', 'chat']);
  const item = itemMap.get(id);
  const labelKey = item?.labelKey;
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id });

  if (!item) return null;

  const route = item.routeId ? getRouteById(item.routeId) : undefined;
  const isHidden = !item.alwaysVisible && hiddenSections.includes(id);

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={4}
      justify={'space-between'}
      ref={setNodeRef}
      className={
        isDragging
          ? stylex.props(styles.item, styles.itemDragging).className
          : stylex.props(styles.item).className
      }
      style={{
        opacity: isHidden && !isDragging ? 0.5 : undefined,
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      {...attributes}
    >
      <Flexbox horizontal align={'center'} gap={8}>
        <Flexbox
          ref={setActivatorNodeRef}
          style={{ cursor: isDragging ? 'grabbing' : 'grab', flexShrink: 0, touchAction: 'none' }}
          {...listeners}
        >
          <Icon
            icon={GripVertical}
            size={ICON_SIZE.sm}
            style={{ color: cssVar.colorTextQuaternary }}
          />
        </Flexbox>
        {(route?.icon ?? item.icon) && <Icon icon={route?.icon ?? item.icon} />}
        <Text>{labelKey ? t(labelKey as any, { ns: item.labelNs ?? 'common' }) : item.label}</Text>
      </Flexbox>
      {item.alwaysVisible ? (
        <Tooltip title={t('navPanel.pinned' as any)}>
          <ActionIcon
            aria-label={t('navPanel.pinned' as any)}
            icon={PinIcon}
            size={'small'}
            style={{ cursor: 'default', opacity: 0.45 }}
          />
        </Tooltip>
      ) : (
        <Tooltip title={t(isHidden ? ('navPanel.hidden' as any) : ('navPanel.visible' as any))}>
          <ActionIcon
            aria-label={t(isHidden ? ('navPanel.hidden' as any) : ('navPanel.visible' as any))}
            icon={isHidden ? EyeOff : Eye}
            size={'small'}
            onClick={() => onToggle(id)}
          />
        </Tooltip>
      )}
    </Flexbox>
  );
});

// ---------------------------------------------------------------------------
// AccordionGroup — a non-draggable slot at the outer level that wraps a nested
// SortableContext for accordion items. Registers with useSortable so other outer
// items can reorder relative to its position, but has no drag activator of its own.
// ---------------------------------------------------------------------------

const AccordionGroup = memo<{ children: React.ReactNode }>(({ children }) => {
  const { setNodeRef, transform, transition } = useSortable({ id: ACCORDION_GROUP_ID });

  return (
    <div
      className={stylex.props(styles.accordionGroup).className}
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
    >
      <Flexbox gap={2}>{children}</Flexbox>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Drag overlay item (static, no sortable hooks)
// ---------------------------------------------------------------------------

const OverlayItem = memo<{ id: string; itemMap: ReadonlyMap<string, SidebarItemConfig> }>(
  ({ id, itemMap }) => {
    const { t } = useTranslation(['common', 'channel', 'chat']);
    const agentLabelKey = 'navPanel.agent';

    // Accordion group overlay: render a compact representation
    if (id === ACCORDION_GROUP_ID) {
      return (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.overlay).className}
          gap={8}
        >
          <Icon
            icon={GripVertical}
            size={ICON_SIZE.sm}
            style={{ color: cssVar.colorTextQuaternary }}
          />
          <Text>{t(agentLabelKey as any)}</Text>
          <Text type={'secondary'}>+ {t('recents' as any)}</Text>
        </Flexbox>
      );
    }

    const item = itemMap.get(id);
    if (!item) return null;
    const route = item.routeId ? getRouteById(item.routeId) : undefined;
    const labelKey = item.id === 'agent' ? agentLabelKey : item.labelKey;
    const labelNs = item.id === 'agent' ? 'common' : (item.labelNs ?? 'common');
    const resolvedIcon = route?.icon ?? item.icon;

    return (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.overlay).className}
        gap={8}
      >
        <Icon
          icon={GripVertical}
          size={ICON_SIZE.sm}
          style={{ color: cssVar.colorTextQuaternary }}
        />
        {resolvedIcon && <Icon icon={resolvedIcon} />}
        <Text>{labelKey ? t(labelKey as any, { ns: labelNs }) : item.label}</Text>
      </Flexbox>
    );
  },
);

// ---------------------------------------------------------------------------
// Main content
// ---------------------------------------------------------------------------

/** Flatten outer list (with ACCORDION_GROUP_ID placeholder) + inner accordion items → full list. */
const flattenItems = (outer: string[], inner: string[]): string[] =>
  outer.flatMap((id) => (id === ACCORDION_GROUP_ID ? inner : [id]));

const CustomizeSidebarContent = memo(() => {
  const { close } = useModalContext();
  const { t: commonT } = useTranslation('common');
  const activeWorkspaceId = useActiveWorkspaceId();
  const storeItems = useGlobalStore(systemStatusSelectors.sidebarItems(activeWorkspaceId));
  const storeHiddenSections = useGlobalStore(
    systemStatusSelectors.hiddenSidebarSections(activeWorkspaceId),
  );
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const isWorkspaceMode = !!useActiveWorkspaceSlug();
  const channelsEnabled = useChannelsEnabled();
  const businessItems = useBusinessNavItems();
  const itemMap = useMemo(() => {
    if (businessItems.length === 0) return BASE_ITEM_MAP;
    const next = new Map(BASE_ITEM_MAP);
    for (const item of businessItems) {
      next.set(item.key, toBusinessSidebarItemConfig(item));
    }
    return next;
  }, [businessItems]);
  const sortableItemIds = useMemo(
    () => getSortableSidebarItemIds(isWorkspaceMode, { businessItems, channelsEnabled }),
    [isWorkspaceMode, businessItems, channelsEnabled],
  );
  const filteredStoreItems = useMemo(
    () => storeItems.filter((id) => sortableItemIds.has(id)),
    [storeItems, sortableItemIds],
  );

  // Local draft state — persisted only when the user confirms the modal.
  const [items, setItems] = useState<string[]>(filteredStoreItems);
  const [hiddenSections, setHiddenSections] = useState<string[]>(storeHiddenSections);
  const [shouldResetExpandedKeys, setShouldResetExpandedKeys] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);

  // Derive outer (with group placeholder) and inner (accordion items)
  const { innerItems, outerItems } = useMemo(() => {
    const outer: string[] = [];
    const inner: string[] = [];
    let insertedGroup = false;

    for (const id of items) {
      if (isAccordionKey(id)) {
        inner.push(id);
        if (!insertedGroup) {
          outer.push(ACCORDION_GROUP_ID);
          insertedGroup = true;
        }
      } else {
        outer.push(id);
      }
    }

    return { innerItems: inner, outerItems: outer };
  }, [items]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );

  const toggleSection = useCallback(
    (key: string) => {
      const isHidden = hiddenSections.includes(key);
      const newHidden = setSidebarSectionHidden(hiddenSections, key, !isHidden);
      setHiddenSections(newHidden);
    },
    [hiddenSections],
  );

  const handleResetDefault = useCallback(() => {
    setItems(DEFAULT_SIDEBAR_ITEMS.filter((id) => sortableItemIds.has(id)));
    setHiddenSections(getDefaultHiddenSections(isWorkspaceMode));
    setShouldResetExpandedKeys(true);
  }, [sortableItemIds, isWorkspaceMode]);

  const handleConfirm = useCallback(() => {
    updateSystemStatus(
      {
        hiddenSidebarSections: hiddenSections,
        sidebarItems: mergeAvailableSidebarItems(storeItems, items, sortableItemIds),
        ...(shouldResetExpandedKeys
          ? { sidebarExpandedKeys: DEFAULT_HOME_SIDEBAR_EXPANDED_KEYS }
          : {}),
      },
      'customizeSidebar',
    );
    close();
  }, [
    close,
    hiddenSections,
    items,
    shouldResetExpandedKeys,
    sortableItemIds,
    storeItems,
    updateSystemStatus,
  ]);

  // Collision detection: restrict targets to the same container as the active item.
  // - Active in inner (recents/agent) → only collide with inner items
  // - Active in outer (pages/community/... or the group itself) → only collide with outer items
  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const activeId = args.active.id as string;
    const isInner = isAccordionKey(activeId);
    const droppableContainers = args.droppableContainers.filter((c) => {
      const id = c.id as string;
      const targetIsInner = isAccordionKey(id);
      return isInner === targetIsInner;
    });
    return closestCenter({ ...args, droppableContainers });
  }, []);

  // ---- DnD handlers ----

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveId(event.active.id as string);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActiveId(null);
      if (!over || active.id === over.id) return;

      const activeKey = active.id as string;
      const overKey = over.id as string;

      let next: string[];
      if (isAccordionKey(activeKey)) {
        // Inner reorder (recents ↔ agent)
        const oldIdx = innerItems.indexOf(activeKey);
        const newIdx = innerItems.indexOf(overKey);
        if (oldIdx === -1 || newIdx === -1) return;
        next = flattenItems(outerItems, arrayMove(innerItems, oldIdx, newIdx));
      } else {
        // Outer reorder (pages/community/... or the whole accordion group)
        const oldIdx = outerItems.indexOf(activeKey);
        const newIdx = outerItems.indexOf(overKey);
        if (oldIdx === -1 || newIdx === -1) return;
        next = flattenItems(arrayMove(outerItems, oldIdx, newIdx), innerItems);
      }

      setItems(next);
    },
    [innerItems, outerItems],
  );

  const handleDragCancel = useCallback(() => {
    setActiveId(null);
  }, []);

  const renderItem = (id: string) => (
    <SortableItem
      hiddenSections={hiddenSections}
      id={id}
      itemMap={itemMap}
      key={id}
      onToggle={toggleSection}
    />
  );

  return (
    <>
      <DndContext
        collisionDetection={collisionDetection}
        sensors={sensors}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
        onDragStart={handleDragStart}
      >
        <SortableContext items={outerItems} strategy={verticalListSortingStrategy}>
          <Flexbox gap={2}>
            {outerItems.map((id) =>
              id === ACCORDION_GROUP_ID ? (
                <AccordionGroup key={id}>
                  <SortableContext items={innerItems} strategy={verticalListSortingStrategy}>
                    {innerItems.map(renderItem)}
                  </SortableContext>
                </AccordionGroup>
              ) : (
                renderItem(id)
              ),
            )}
          </Flexbox>
        </SortableContext>

        {createPortal(
          <DragOverlay dropAnimation={{ sideEffects: defaultDropAnimationSideEffects({}) }}>
            {activeId ? <OverlayItem id={activeId} itemMap={itemMap} /> : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
      <div {...stylex.props(styles.footer)}>
        <Button
          block
          htmlType="button"
          icon={<Icon icon={RotateCcw} />}
          onClick={handleResetDefault}
        >
          {commonT('navPanel.resetDefault')}
        </Button>
        <Button block htmlType="button" variant="primary" onClick={handleConfirm}>
          {commonT('confirm')}
        </Button>
      </div>
    </>
  );
});

// ---------------------------------------------------------------------------
// Modal entry
// ---------------------------------------------------------------------------

export const openCustomizeSidebarModal = (): ModalInstance =>
  createModal({
    content: <CustomizeSidebarContent />,
    footer: null,
    maskClosable: true,
    title: t('navPanel.customizeSidebar', { ns: 'common' }),
    width: 360,
  });
