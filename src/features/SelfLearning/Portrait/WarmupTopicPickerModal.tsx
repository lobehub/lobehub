'use client';

import {
  Button,
  Center,
  Checkbox,
  createModal,
  Empty,
  Flexbox,
  Icon,
  Input,
  Spin,
  Tag,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useDebounce } from 'ahooks';
import dayjs from 'dayjs';
import { t as i18nT } from 'i18next';
import { HistoryIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import {
  expertiseService,
  type HistoryTopicItem,
  type HistoryTopicsCursor,
  type IngestHistoryOptions,
} from '@/services/expertise';

import {
  getInitialWarmupMode,
  getVisiblePresetCounts,
  MAX_MANUAL_WARMUP_TOPICS,
  resolveWarmupRequest,
  toggleSelectedTopicId,
  type WarmupSelectionMode,
} from './warmupSelection';

const PAGE_SIZE = 30;

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    paddingBlockStart: 4,
  },
  footer: {
    display: 'flex',
    gap: 12,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlockStart: 12,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    overflowY: 'auto',
    height: 320,
    paddingBlock: 4,
    paddingInline: 4,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  row: {
    cursor: 'pointer',
    display: 'flex',
    gap: 10,
    alignItems: 'center',
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: cssVar.borderRadiusSM,
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
  },
  rowSelected: {
    backgroundColor: {
      'default': cssVar.colorFillSecondary,
      ':hover': cssVar.colorFillSecondary,
    },
  },
  rowMeta: {
    display: 'flex',
    flex: 'none',
    gap: 8,
    alignItems: 'center',
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  rowTitle: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
    fontSize: 13,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  stateBox: {
    height: '100%',
    minHeight: 220,
  },
});

const formatActivityDate = (date: Date) => {
  const d = dayjs(date);
  return d.year() === dayjs().year() ? d.format('MM-DD') : d.format('YYYY-MM-DD');
};

export interface WarmupTopicPickerProps {
  agentId: string;
  candidateCount?: number;
  onStart: (options?: IngestHistoryOptions) => Promise<boolean>;
}

const WarmupTopicPickerContent = ({
  agentId,
  candidateCount: initialCandidateCount,
  onStart,
}: WarmupTopicPickerProps) => {
  const { t } = useTranslation('selfLearning');
  const { close } = useModalContext();

  const { data: fetchedCount } = useClientDataSWR(
    initialCandidateCount === undefined ? ['selfLearning', 'warmupCount', agentId] : null,
    () => expertiseService.countHistory(agentId),
    { revalidateOnFocus: false },
  );
  const totalCount = initialCandidateCount ?? fetchedCount?.candidateCount;

  const [pickedMode, setPickedMode] = useState<WarmupSelectionMode | null>(null);
  const mode = pickedMode ?? getInitialWarmupMode(totalCount);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search.trim(), { wait: 300 });

  const {
    data: firstPage,
    error: firstPageError,
    isLoading: loadingFirstPage,
    mutate: retryFirstPage,
  } = useClientDataSWR(
    ['selfLearning', 'warmupTopics', agentId, debouncedSearch],
    () =>
      expertiseService.listHistoryTopics({
        agentId,
        limit: PAGE_SIZE,
        search: debouncedSearch || undefined,
      }),
    { revalidateOnFocus: false },
  );

  // Additional pages loaded via "Load more" are scoped to the query string they were fetched for.
  const [extraState, setExtraState] = useState<{
    items: HistoryTopicItem[];
    nextCursor?: HistoryTopicsCursor;
    query: string;
  }>({ items: [], query: '' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const extraMatchesQuery = extraState.query === debouncedSearch;
  const items = firstPage
    ? extraMatchesQuery
      ? [...firstPage.items, ...extraState.items]
      : firstPage.items
    : [];
  const nextCursor = extraMatchesQuery ? extraState.nextCursor : firstPage?.nextCursor;

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const query = debouncedSearch;
    setLoadingMore(true);
    try {
      const page = await expertiseService.listHistoryTopics({
        agentId,
        cursor: nextCursor,
        limit: PAGE_SIZE,
        search: query || undefined,
      });
      setExtraState((prev) => ({
        items: prev.query === query ? [...prev.items, ...page.items] : page.items,
        nextCursor: page.nextCursor,
        query,
      }));
    } catch {
      toast.error(t('warmup.picker.loadFailed'));
    } finally {
      setLoadingMore(false);
    }
  };

  const selectPreset = (nextMode: WarmupSelectionMode) => {
    setPickedMode(nextMode);
    if (nextMode.type !== 'manual') {
      setSelectedIds(new Set());
    }
  };

  const toggleTopic = (topicId: string) => {
    setPickedMode({ type: 'manual' });
    setSelectedIds((prev) => {
      const { capped, next } = toggleSelectedTopicId(prev, topicId);
      if (capped) {
        toast.info(t('warmup.picker.maxSelected', { max: MAX_MANUAL_WARMUP_TOPICS }));
      }
      return next;
    });
  };

  const request = resolveWarmupRequest(mode, selectedIds);
  const visiblePresets = getVisiblePresetCounts(totalCount);

  const confirmLabel =
    mode.type === 'manual'
      ? t('warmup.picker.startSelected', { count: selectedIds.size })
      : mode.type === 'recent'
        ? t('warmup.picker.startRecent', {
            count: totalCount !== undefined ? Math.min(mode.limit, totalCount) : mode.limit,
          })
        : totalCount !== undefined
          ? t('warmup.picker.startAll', { count: totalCount })
          : t('warmup.picker.startAllUnknown');

  const canSubmit =
    !submitting && request !== null && !(totalCount !== undefined && totalCount === 0);

  const handleConfirm = async () => {
    if (!request || submitting) return;
    setSubmitting(true);
    try {
      const started = await onStart(request);
      if (started) close();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div {...stylex.props(styles.body)}>
      <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
        {visiblePresets.map((n) => {
          const active = mode.type === 'recent' && mode.limit === n;
          return (
            <Button
              key={n}
              size={'small'}
              variant={active ? 'primary' : 'outline'}
              onClick={() => selectPreset({ limit: n, type: 'recent' })}
            >
              {t('warmup.picker.presetRecent', { count: n })}
            </Button>
          );
        })}
        <Button
          size={'small'}
          variant={mode.type === 'all' ? 'primary' : 'outline'}
          onClick={() => selectPreset({ type: 'all' })}
        >
          {totalCount !== undefined
            ? t('warmup.picker.presetAll', { count: totalCount })
            : t('warmup.picker.presetAllUnknown')}
        </Button>
      </Flexbox>

      <Input
        allowClear
        placeholder={t('warmup.picker.searchPlaceholder')}
        prefix={<Icon icon={SearchIcon} />}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />

      <div {...stylex.props(styles.list)}>
        {loadingFirstPage ? (
          <Center {...stylex.props(styles.stateBox)}>
            <Spin />
          </Center>
        ) : firstPageError && items.length === 0 ? (
          <Center {...stylex.props(styles.stateBox)}>
            <Flexbox align={'center'} gap={8}>
              <Text fontSize={13} type={'secondary'}>
                {t('warmup.picker.loadFailed')}
              </Text>
              <Button size={'small'} variant={'outline'} onClick={() => void retryFirstPage()}>
                {t('retry', { ns: 'common' })}
              </Button>
            </Flexbox>
          </Center>
        ) : items.length === 0 ? (
          <Center {...stylex.props(styles.stateBox)}>
            <Empty
              description={debouncedSearch ? t('warmup.picker.emptySearch') : t('warmup.idleNone')}
              icon={HistoryIcon}
            />
          </Center>
        ) : (
          <>
            {items.map((item) => {
              const checked = selectedIds.has(item.topicId);
              return (
                <label
                  key={item.topicId}
                  {...stylex.props(styles.row, checked && styles.rowSelected)}
                >
                  <Checkbox checked={checked} onChange={() => toggleTopic(item.topicId)} />
                  <span {...stylex.props(styles.rowTitle)}>
                    {item.title?.trim() || t('warmup.picker.untitled')}
                  </span>
                  <div {...stylex.props(styles.rowMeta)}>
                    {item.reviewed && <Tag size={'small'}>{t('warmup.picker.reviewed')}</Tag>}
                    <span>{t('warmup.picker.messageCount', { count: item.messageCount })}</span>
                    <span>{formatActivityDate(item.lastActivityAt)}</span>
                  </div>
                </label>
              );
            })}
            {nextCursor && (
              <Center paddingBlock={6}>
                <Button
                  loading={loadingMore}
                  size={'small'}
                  variant={'ghost'}
                  onClick={() => void loadMore()}
                >
                  {t('warmup.picker.loadMore')}
                </Button>
              </Center>
            )}
          </>
        )}
      </div>

      <div {...stylex.props(styles.footer)}>
        <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
          {mode.type === 'manual' ? (
            <>
              <Text fontSize={12.5} type={'secondary'}>
                {selectedIds.size > 0
                  ? t('warmup.picker.selectedSummary', { count: selectedIds.size })
                  : t('warmup.picker.selectedEmpty')}
              </Text>
              {selectedIds.size > 0 && (
                <Button size={'small'} variant={'ghost'} onClick={() => setSelectedIds(new Set())}>
                  {t('warmup.picker.clearSelection')}
                </Button>
              )}
            </>
          ) : (
            <Text fontSize={12.5} type={'secondary'}>
              {t('warmup.picker.hint')}
            </Text>
          )}
        </Flexbox>

        <Flexbox horizontal gap={8} style={{ flex: 'none' }}>
          <Button variant={'outline'} onClick={close}>
            {t('cancel', { ns: 'common' })}
          </Button>
          <Button
            disabled={!canSubmit}
            icon={HistoryIcon}
            loading={submitting}
            variant={'primary'}
            onClick={() => void handleConfirm()}
          >
            {confirmLabel}
          </Button>
        </Flexbox>
      </div>
    </div>
  );
};

export const openWarmupTopicPicker = (props: WarmupTopicPickerProps) =>
  createModal({
    content: <WarmupTopicPickerContent {...props} />,
    footer: null,
    maskClosable: true,
    title: i18nT('warmup.picker.title', { ns: 'selfLearning' }),
    width: 'min(92vw, 560px)',
  });
