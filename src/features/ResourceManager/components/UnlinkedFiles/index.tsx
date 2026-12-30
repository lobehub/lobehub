'use client';

import { Alert, Button, Center, confirmModal, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Trash2Icon } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import RowsSketch from '@/components/Skeleton/Sketch/Rows';
import NavHeader from '@/features/NavHeader';
import { fileService } from '@/services/file';
import { formatSize } from '@/utils/format';

import DriveCategoryTabs from '../Explorer/Header/DriveCategoryTabs';
import { ORPHANED_CATEGORY_ORDER } from './categoryMeta';
import CategorySection from './CategorySection';
import { type OrphanedFile, useOrphanedFiles } from './useOrphanedFiles';

const styles = stylex.create({
  actionBar: {
    backgroundColor: cssVar.colorBgContainer,
    borderTopColor: cssVar.colorBorderSecondary,
    borderTopStyle: 'solid',
    borderTopWidth: 1,
    bottom: 0,
    paddingBlock: 12,
    position: 'sticky',
  },
  body: {
    marginInline: 'auto',
    maxWidth: 960,
    paddingBlockStart: 24,
    paddingInline: 24,
    width: '100%',
  },
});

/**
 * Files the user still pays storage for but can no longer reach: uploads whose
 * generation, agent document, share or tool call was deleted. The server lists
 * them by reason, largest first, and re-checks every reference before it
 * deletes, so a file that became referenced since the list loaded is kept.
 */
const UnlinkedFiles = memo(() => {
  const { t } = useTranslation(['file', 'common']);
  const { data, error, isLoading, mutate } = useOrphanedFiles();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const sections = useMemo(() => {
    const items = data?.items ?? [];
    return ORPHANED_CATEGORY_ORDER.map((category) => {
      const categoryItems = items.filter((item) => item.category === category);
      return {
        bytes: categoryItems.reduce((total, item) => total + item.size, 0),
        category,
        items: categoryItems,
      };
    }).filter((section) => section.items.length > 0);
  }, [data]);

  const totalBytes = sections.reduce((total, section) => total + section.bytes, 0);
  const chosen = (data?.items ?? []).filter((item) => selected.has(item.id));
  const chosenBytes = chosen.reduce((total, item) => total + item.size, 0);

  const toggle = useCallback((items: OrphanedFile[], next: boolean) => {
    setSelected((previous) => {
      const updated = new Set(previous);
      for (const item of items) {
        if (next) updated.add(item.id);
        else updated.delete(item.id);
      }
      return updated;
    });
  }, []);

  const deleteChosen = () => {
    const ids = chosen.map((item) => item.id);
    // The list belongs to this workspace; a confirmation that outlives a
    // workspace switch must not delete in the next one.
    const workspace = getActiveWorkspaceId();

    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('unlinked.confirm.content', { count: ids.length, size: formatSize(chosenBytes) }),
      okButtonProps: { danger: true },
      okText: t('unlinked.confirm.ok', { count: ids.length }),
      onOk: async () => {
        if (getActiveWorkspaceId() !== workspace) {
          toast.error(t('unlinked.scopeChanged'));
          return;
        }
        try {
          const result = await fileService.removeOrphanedFiles(ids);
          setSelected(new Set());
          if (result.count < ids.length) {
            toast.warning(
              t('unlinked.partial', {
                kept: ids.length - result.count,
                size: formatSize(result.bytes),
              }),
            );
          } else {
            toast.success(t('unlinked.freed', { size: formatSize(result.bytes) }));
          }
        } catch {
          toast.error(t('unlinked.deleteFailed'));
        } finally {
          await mutate();
        }
      },
      title: t('unlinked.confirm.title', { count: ids.length }),
    });
  };

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        left={
          <Flexbox style={{ marginLeft: 4, minWidth: 0 }}>
            <DriveCategoryTabs />
          </Flexbox>
        }
      />
      <Flexbox flex={1} style={{ overflowY: 'auto' }}>
        <Flexbox gap={16} {...stylex.props(styles.body)}>
          <Flexbox gap={4}>
            <Text as={'h2'} fontSize={18} style={{ margin: 0 }} weight={600}>
              {t('unlinked.title')}
            </Text>
            <Text type={'secondary'}>
              {sections.length > 0
                ? t('unlinked.summary', {
                    count: data?.items.length ?? 0,
                    size: formatSize(totalBytes),
                  })
                : t('unlinked.description')}
            </Text>
          </Flexbox>

          {error && !data ? (
            <Center gap={12} style={{ minHeight: 240 }}>
              <Text type={'secondary'}>{t('unlinked.loadFailed')}</Text>
              <Button onClick={() => void mutate()}>{t('retry', { ns: 'common' })}</Button>
            </Center>
          ) : isLoading && !data ? (
            <RowsSketch lead={'square'} rows={5} />
          ) : sections.length === 0 ? (
            <Center style={{ minHeight: 240 }}>
              <Text type={'secondary'}>{t('unlinked.empty')}</Text>
            </Center>
          ) : (
            <>
              {data?.truncated && <Alert showIcon title={t('unlinked.truncated')} type={'info'} />}
              <Flexbox>
                {sections.map((section, index) => (
                  <CategorySection
                    bytes={section.bytes}
                    category={section.category}
                    defaultOpen={index === 0}
                    items={section.items}
                    key={section.category}
                    selected={selected}
                    onToggle={toggle}
                  />
                ))}
              </Flexbox>
              <Flexbox
                horizontal
                align={'center'}
                gap={12}
                justify={'space-between'}
                {...stylex.props(styles.actionBar)}
              >
                <Text type={'secondary'}>
                  {chosen.length > 0
                    ? t('unlinked.selected', {
                        count: chosen.length,
                        size: formatSize(chosenBytes),
                      })
                    : t('unlinked.selectHint')}
                </Text>
                <Button
                  disabled={chosen.length === 0}
                  icon={<Icon icon={Trash2Icon} />}
                  variant={'destructive'}
                  onClick={deleteChosen}
                >
                  {t('unlinked.delete')}
                </Button>
              </Flexbox>
            </>
          )}
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

UnlinkedFiles.displayName = 'UnlinkedFiles';

export default UnlinkedFiles;
