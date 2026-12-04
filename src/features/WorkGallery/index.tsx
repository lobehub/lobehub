'use client';

import type { WorkSummaryItem } from '@lobechat/types';
import { Button, Center, createStaticStyles, cssVar, cx, Empty, Flexbox } from '@lobehub/ui';
import { PackageOpenIcon, TriangleAlertIcon } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import CanvasStorageSummary from '@/features/CanvasStorage/Summary';
import {
  summarizeCanvasStorage,
  useFetchCanvasStorage,
} from '@/features/CanvasStorage/useCanvasStorage';
import NavHeader from '@/features/NavHeader';
import { useFetchAgentList } from '@/hooks/useFetchAgentList';
import { useDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';
import { isMobileSurface } from '@/utils/mobileSurface';
import { formatWorkVersionCost } from '@/utils/workVersionCost';

import type { WorkGalleryKey } from './const';
import { useWorkspaceWorksInfinite } from './hooks';
import WorkGallerySkeleton, { WorkGalleryCardsSkeleton } from './Skeleton';
import { useOpenWork } from './useOpenWork';
import WorkPreviewCard from './WorkPreviewCard';
import WorksTypeTabs from './WorksTypeTabs';

const styles = createStaticStyles(({ css }) => ({
  agentFilter: css`
    flex: none;

    padding-inline: 10px;
    border: 1px solid transparent;
    border-radius: 999px;

    color: ${cssVar.colorTextSecondary};
  `,
  // The avatar already carries visual weight on the leading side.
  agentFilterWithAvatar: css`
    padding-inline-start: 5px;
  `,
  agentFilterActive: css`
    border-color: ${cssVar.colorBorder};
    color: ${cssVar.colorText};
    background: ${cssVar.colorFillQuaternary};
  `,
  cardList: css`
    display: grid;
    grid-template-columns: repeat(3, minmax(280px, 1fr));
    gap: ${densityVars.sectionGap};
    width: 100%;

    @media (width >= 1600px) {
      grid-template-columns: repeat(4, minmax(280px, 1fr));
    }

    @media (width <= 920px) {
      grid-template-columns: repeat(2, minmax(280px, 1fr));
    }

    @media (width <= 620px) {
      grid-template-columns: minmax(0, 1fr);
    }
  `,
  container: css`
    height: 100%;
  `,
  emptyState: css`
    height: 100%;
    min-height: 320px;
  `,
  filterBar: css`
    scrollbar-width: none;

    overflow: auto hidden;
    flex: none;

    padding-block: ${densityVars.contentGap} 10px;
    padding-inline: ${densityVars.pagePaddingInline};

    &::-webkit-scrollbar {
      display: none;
    }
  `,
  groupCount: css`
    flex: none;
    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
  `,
  groupHeader: css`
    display: flex;
    gap: 10px;
    align-items: baseline;
    margin-block-end: ${densityVars.spaceBase};
  `,
  groupTitle: css`
    font-size: ${densityVars.fontSize};
    font-weight: 600;
    color: ${cssVar.colorText};
  `,
  loadMoreError: css`
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    justify-content: center;

    padding-block: ${densityVars.cardPadding};

    font-size: 13px;
    color: ${cssVar.colorTextTertiary};
  `,
  retry: css`
    cursor: pointer;

    padding-block: 4px;
    padding-inline: ${densityVars.contentGap};
    border: 1px solid ${cssVar.colorBorder};
    border-radius: 6px;

    font-size: 13px;
    color: ${cssVar.colorTextSecondary};

    background: ${cssVar.colorBgContainer};

    &:hover {
      border-color: ${cssVar.colorTextTertiary};
      color: ${cssVar.colorText};
    }
  `,
  typeBar: css`
    flex: none;
    padding-block: ${densityVars.contentGap} 0;
    padding-inline: ${densityVars.pagePaddingInline};
  `,
  scroll: css`
    overflow: hidden auto;
    flex: 1;

    min-height: 0;
    padding-block: 8px ${densityVars.pagePaddingBlockEnd};
    padding-inline: ${densityVars.pagePaddingInline};
  `,
}));

interface AgentFilterProps {
  active: boolean;
  agentId: string;
  onSelect: (agentId: string) => void;
}

const AgentFilter = memo<AgentFilterProps>(({ active, agentId, onSelect }) => {
  const agent = useAgentDisplayMeta(agentId);
  if (!agent) return null;

  return (
    <Button
      size={'small'}
      variant={'ghost'}
      className={cx(
        styles.agentFilter,
        styles.agentFilterWithAvatar,
        active && styles.agentFilterActive,
      )}
      icon={
        <AgentAvatar
          agentId={agentId}
          avatar={agent.avatar}
          background={agent.backgroundColor}
          name={agent.title}
          size={20}
        />
      }
      onClick={() => onSelect(agentId)}
    >
      {agent.title}
    </Button>
  );
});

AgentFilter.displayName = 'AgentFilter';

interface WorkGalleryProps {
  galleryKey: WorkGalleryKey;
}

const WorkGallery = memo<WorkGalleryProps>(({ galleryKey }) => {
  const { t, i18n } = useTranslation('file');
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const { tokens } = useDensity();
  useFetchAgentList();

  const { items, error, hasMore, isLoadingInitial, isLoadingMore, loadMore, reload } =
    useWorkspaceWorksInfinite(galleryKey);

  // Canvas cards name the file storage they hold; only the caller's own
  // canvases have a size, so a teammate's card simply shows none.
  const hasCanvas = galleryKey === 'canvas' || items.some((item) => item.type === 'canvas');
  const { data: canvasStorage } = useFetchCanvasStorage(hasCanvas);
  const canvasSummary = useMemo(() => summarizeCanvasStorage(canvasStorage), [canvasStorage]);

  const agentIds = useMemo(
    () => [...new Set(items.map((item) => item.originAgentId).filter(Boolean))] as string[],
    [items],
  );
  const filteredItems = useMemo(
    () => (activeAgentId ? items.filter((item) => item.originAgentId === activeAgentId) : items),
    [activeAgentId, items],
  );
  const groups = useMemo(() => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const dateKey = (date: Date) =>
      `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const todayKey = dateKey(today);
    const yesterdayKey = dateKey(yesterday);
    const byDate = new Map<string, { items: WorkSummaryItem[]; title: string }>();

    for (const item of filteredItems) {
      const date = new Date(item.updatedAt);
      const key = dateKey(date);
      const title =
        key === todayKey
          ? t('work.date.today')
          : key === yesterdayKey
            ? t('work.date.yesterday')
            : new Intl.DateTimeFormat(i18n.language, {
                day: 'numeric',
                month: 'short',
                year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
              }).format(date);
      const group = byDate.get(key);
      if (group) group.items.push(item);
      else byDate.set(key, { items: [item], title });
    }

    return [...byDate.entries()].map(([key, group]) => ({
      key,
      ...group,
      totalCost: formatWorkVersionCost(
        group.items.reduce((total, item) => total + (item.totalCost || 0), 0),
      ),
    }));
  }, [filteredItems, i18n.language, t]);

  const handleOpen = useOpenWork();

  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinelRef.current;
    if (!element || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMore && !isLoadingMore) loadMore();
      },
      { rootMargin: '240px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasMore, isLoadingMore, loadMore]);

  const renderBody = () => {
    if (error && items.length === 0)
      return (
        <Center className={styles.emptyState} gap={12}>
          <Empty
            description={t('work.loadError')}
            icon={TriangleAlertIcon}
            title={t('work.loadErrorTitle')}
          />
          <button className={styles.retry} type={'button'} onClick={() => reload()}>
            {t('work.retry')}
          </button>
        </Center>
      );

    if (items.length === 0)
      return (
        <Center className={styles.emptyState}>
          <Empty
            description={t('work.empty.desc')}
            icon={PackageOpenIcon}
            title={t('work.empty.title')}
          />
        </Center>
      );

    if (filteredItems.length === 0)
      return (
        <Center className={styles.emptyState}>
          <Empty description={t('work.agentEmpty.desc')} title={t('work.agentEmpty.title')} />
        </Center>
      );

    return (
      <>
        <Flexbox gap={tokens.space4xl}>
          {groups.map((group) => (
            <section key={group.key}>
              <div className={styles.groupHeader}>
                <span className={styles.groupTitle}>{group.title}</span>
                <span className={styles.groupCount}>
                  {t('work.count', { count: group.items.length })}
                </span>
                {group.totalCost && (
                  <span className={styles.groupCount}>
                    {t('work.totalCost', { cost: group.totalCost })}
                  </span>
                )}
              </div>
              <div className={styles.cardList}>
                {group.items.map((item) => (
                  <WorkPreviewCard
                    item={item}
                    key={item.id}
                    storage={
                      item.resourceId ? canvasSummary.byCanvas.get(item.resourceId) : undefined
                    }
                    onOpen={handleOpen}
                  />
                ))}
              </div>
            </section>
          ))}
        </Flexbox>
        <div aria-hidden ref={sentinelRef} style={{ height: 1 }} />
        {isLoadingMore ? (
          <Flexbox style={{ marginBlockStart: 12 }}>
            <WorkGalleryCardsSkeleton count={4} />
          </Flexbox>
        ) : error ? (
          <div className={styles.loadMoreError}>
            <span>{t('work.loadMoreError')}</span>
            <button className={styles.retry} type={'button'} onClick={() => reload()}>
              {t('work.retry')}
            </button>
          </div>
        ) : null}
      </>
    );
  };

  // The type switch lives in the page header, right next to the panel toggle. A
  // header that only hosted the toggle left a blank band above a floating row.
  // Mobile keeps the switch on its own row: there the header is the back +
  // drawer pair, which a five-item switch would crowd.
  const mobile = isMobileSurface();

  const typeTabs = <WorksTypeTabs activeKey={galleryKey} />;

  const typeBar =
    mobile || galleryKey === 'canvas' ? (
      <Flexbox className={styles.typeBar} gap={12}>
        {mobile ? typeTabs : null}
        {galleryKey === 'canvas' && <CanvasStorageSummary summary={canvasSummary} />}
      </Flexbox>
    ) : null;

  const body =
    isLoadingInitial && items.length === 0 ? (
      <>
        {typeBar}
        <WorkGallerySkeleton />
      </>
    ) : (
      <>
        {typeBar}
        {agentIds.length > 0 && (
          <Flexbox horizontal align={'center'} className={styles.filterBar} gap={4}>
            <Button
              className={cx(styles.agentFilter, !activeAgentId && styles.agentFilterActive)}
              size={'small'}
              variant={'ghost'}
              onClick={() => setActiveAgentId(null)}
            >
              {t('work.agentFilter.all')}
            </Button>
            {agentIds.map((agentId) => (
              <AgentFilter
                active={activeAgentId === agentId}
                agentId={agentId}
                key={agentId}
                onSelect={setActiveAgentId}
              />
            ))}
          </Flexbox>
        )}
        <Flexbox className={styles.scroll}>{renderBody()}</Flexbox>
      </>
    );

  return (
    <Flexbox className={styles.container}>
      <NavHeader
        left={mobile ? undefined : typeTabs}
        styles={mobile ? undefined : { left: { paddingInlineStart: 16 } }}
      />
      {body}
    </Flexbox>
  );
});

WorkGallery.displayName = 'WorkGallery';

export default WorkGallery;
