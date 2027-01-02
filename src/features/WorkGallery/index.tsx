'use client';

import { Button, Center, Empty, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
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
import { densityTokens } from '@/styles/density.stylex';
import { isMobileSurface } from '@/utils/mobileSurface';

import type { WorkGalleryKey } from './const';
import { WorkGalleryGrid } from './Grid';
import { useWorkspaceWorksInfinite } from './hooks';
import WorkGallerySkeleton, { WorkGalleryCardSkeletons } from './Skeleton';
import { useOpenWork } from './useOpenWork';
import WorkPreviewCard from './WorkPreviewCard';
import WorksTypeTabs from './WorksTypeTabs';

const styles = stylex.create({
  agentFilter: {
    flex: 'none',
    paddingInline: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 999,
    color: cssVar.colorTextSecondary,
  },
  // The avatar already carries visual weight on the leading side.
  agentFilterWithAvatar: {
    paddingInlineStart: 5,
  },
  agentFilterActive: {
    borderColor: cssVar.colorBorder,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  container: {
    height: '100%',
  },
  emptyState: {
    height: '100%',
    minHeight: 320,
  },
  filterBar: {
    'scrollbarWidth': 'none',
    'overflowX': 'auto',
    'overflowY': 'hidden',
    'flex': 'none',
    'paddingBlockStart': densityTokens['--lobe-density-content-gap'],
    'paddingBlockEnd': 10,
    'paddingInline': densityTokens['--lobe-density-page-padding-inline'],
    '::-webkit-scrollbar': {
      display: 'none',
    },
  },
  loadMoreError: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    fontSize: 13,
    color: cssVar.colorTextTertiary,
  },
  retry: {
    cursor: 'pointer',
    paddingBlock: 4,
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorder, ':hover': cssVar.colorTextTertiary },
    borderRadius: 6,
    fontSize: 13,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  typeBar: {
    flex: 'none',
    paddingBlockStart: densityTokens['--lobe-density-content-gap'],
    paddingBlockEnd: 0,
    paddingInline: densityTokens['--lobe-density-page-padding-inline'],
  },
  scroll: {
    overflowX: 'hidden',
    overflowY: 'auto',
    flex: '1',
    minHeight: 0,
    paddingBlockStart: 8,
    paddingBlockEnd: densityTokens['--lobe-density-page-padding-block-end'],
    paddingInline: densityTokens['--lobe-density-page-padding-inline'],
  },
});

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
      className={
        stylex.props(
          styles.agentFilter,
          styles.agentFilterWithAvatar,
          active && styles.agentFilterActive,
        ).className
      }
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
  const { t } = useTranslation('file');
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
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
        <Center className={stylex.props(styles.emptyState).className} gap={12}>
          <Empty
            description={t('work.loadError')}
            icon={TriangleAlertIcon}
            title={t('work.loadErrorTitle')}
          />
          <button type={'button'} onClick={() => reload()} {...stylex.props(styles.retry)}>
            {t('work.retry')}
          </button>
        </Center>
      );

    if (items.length === 0)
      return (
        <Center className={stylex.props(styles.emptyState).className}>
          <Empty
            description={t('work.empty.desc')}
            icon={PackageOpenIcon}
            title={t('work.empty.title')}
          />
        </Center>
      );

    if (filteredItems.length === 0)
      return (
        <Center className={stylex.props(styles.emptyState).className}>
          <Empty description={t('work.agentEmpty.desc')} title={t('work.agentEmpty.title')} />
        </Center>
      );

    return (
      <>
        <WorkGalleryGrid>
          {filteredItems.map((item) => (
            <WorkPreviewCard
              item={item}
              key={item.id}
              storage={item.resourceId ? canvasSummary.byCanvas.get(item.resourceId) : undefined}
              onOpen={handleOpen}
            />
          ))}
          {isLoadingMore && <WorkGalleryCardSkeletons count={4} />}
        </WorkGalleryGrid>
        <div aria-hidden ref={sentinelRef} style={{ height: 1 }} />
        {!isLoadingMore && error ? (
          <div {...stylex.props(styles.loadMoreError)}>
            <span>{t('work.loadMoreError')}</span>
            <button type={'button'} onClick={() => reload()} {...stylex.props(styles.retry)}>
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
      <Flexbox className={stylex.props(styles.typeBar).className} gap={12}>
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
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.filterBar).className}
            gap={4}
          >
            <Button
              size={'small'}
              variant={'ghost'}
              className={
                stylex.props(styles.agentFilter, !activeAgentId && styles.agentFilterActive)
                  .className
              }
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
        <Flexbox className={stylex.props(styles.scroll).className}>{renderBody()}</Flexbox>
      </>
    );

  return (
    <Flexbox className={stylex.props(styles.container).className}>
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
