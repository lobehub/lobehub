'use client';

import { Flexbox, SkeletonText, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { densityTokens } from '@/styles/density.stylex';

import { previewSections } from '../helpers';
import { useExpertiseLesson } from '../hooks';

const styles = stylex.create({
  root: {
    /*
     * A row near the fold leaves less room below it than the card wants. base-ui publishes the
     * space it actually has as --available-height; without this the card runs past the viewport
     * and its evidence and click hint become unreachable.
     */
    overflowY: 'auto',
    width: '380px',
    maxWidth: 'min(380px, calc(100vw - 32px))',

    /* less the popup's own chrome, which sits outside this element */

    /*
     * The card prefers the space below the row but flips above when that runs out, so this
     * tracks whichever side Base UI actually chose rather than assuming one of them.
     */
    maxHeight: 'calc(var(--available-height, 100dvh) - 16px)',
  },
  section: {
    display: 'grid',
    gridTemplateColumns: '56px minmax(0, 1fr)',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'baseline',
  },
  separator: {
    flex: 'none',
    height: '1px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  retry: {
    cursor: 'pointer',
    alignSelf: 'flex-start',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  open: {
    flex: 'none',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    whiteSpace: 'nowrap',
  },
  title: {
    textWrap: 'balance',
  },
});

/** Kept low so the card fits beside the row it describes; the rest is one line away. */
const MAX_EVIDENCE = 2;

interface LessonPreviewProps {
  /** Carried from the list row so the card has a header before the fetch lands. */
  code: string;
  layer?: string | null;
  lessonId: string;
  /** The card outlives the pointer leaving the row, so it carries its own way in. */
  lessonPath: string;
  title: string;
}

/**
 * 悬停一条经验时展开的预览卡。
 *
 * 清单一行只放得下「标题 + 靠不靠谱」，但要判断一条经验是否可信，看的是它的理由和用法 ——
 * 那些原来得逐条点进详情页。这里按需拉同一份详情（本地副本，真点进去时直接画出、后台再刷新），
 * 只截取判断需要的部分：为什么、怎么用、最近在哪几次实践里验证过。
 */
const LessonPreview = memo<LessonPreviewProps>(({ code, layer, lessonId, lessonPath, title }) => {
  const { t } = useTranslation('selfLearning');
  const navigate = useWorkspaceAwareNavigate();
  const { data, error, isLoading, revalidate } = useExpertiseLesson(lessonId);

  const sections = previewSections(data?.lesson.sections);
  const evidence = data?.hits.slice(0, MAX_EVIDENCE) ?? [];

  return (
    <Flexbox className={stylex.props(styles.root).className} gap={10} padding={4}>
      <Flexbox gap={6}>
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
          <Text fontSize={12} type={'secondary'} weight={600}>
            {t('rules.detail.eyebrow', { code })}
          </Text>
          {/* The row underneath is no longer under the pointer once it moves in here. */}
          <Link
            to={lessonPath}
            {...stylex.props(styles.open)}
            onClick={(event) => {
              event.preventDefault();
              navigate(lessonPath);
            }}
          >
            {t('preview.open')}
          </Link>
        </Flexbox>
        <Text
          className={stylex.props(styles.title).className}
          fontSize={15}
          lineHeight={1.45}
          weight={600}
        >
          {title}
        </Text>
        <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
          <Text fontSize={12} type={'secondary'}>
            {data
              ? t('rules.detail.meta', {
                  hits: data.lesson.hitCount,
                  runs: data.lesson.hitRunCount,
                })
              : error
                ? t('preview.failed')
                : t('preview.loading')}
          </Text>
          {layer && <Tag size={'small'}>{layer}</Tag>}
        </Flexbox>
      </Flexbox>

      {isLoading && !data && <SkeletonText rows={3} />}

      {/* Without this the card sits on "loading…" forever after a failed read. */}
      {!!error && !data && (
        <Text
          as={'button'}
          className={stylex.props(styles.retry).className}
          fontSize={12}
          type={'info'}
          onClick={() => void revalidate()}
        >
          {t('rules.detail.retry')}
        </Text>
      )}

      {sections.length > 0 && (
        <>
          <div {...stylex.props(styles.separator)} />
          <Flexbox gap={8}>
            {sections.map(({ label, ...section }) => (
              <div key={section.key} {...stylex.props(styles.section)}>
                <Text fontSize={12} type={'secondary'} weight={600}>
                  {label ? t(label) : section.key}
                </Text>
                <Text fontSize={12.5} lineClamp={3} lineHeight={1.6}>
                  {section.body}
                </Text>
              </div>
            ))}
          </Flexbox>
        </>
      )}

      {evidence.length > 0 && (
        <>
          <div {...stylex.props(styles.separator)} />
          <Flexbox gap={6}>
            <Text fontSize={12} type={'secondary'} weight={600}>
              {t('rules.detail.examples')}
            </Text>
            {evidence.map((hit, index) => (
              <Flexbox horizontal align={'flex-start'} gap={8} key={`${hit.createdAt}-${index}`}>
                <Text
                  fontSize={12}
                  style={{ flex: 'none' }}
                  type={hit.outcome === 'pass' ? 'secondary' : 'warning'}
                >
                  {t(`rules.detail.outcome.${hit.outcome}`)}
                </Text>
                <Text fontSize={12} lineClamp={2} type={'secondary'}>
                  {hit.example}
                </Text>
              </Flexbox>
            ))}
            {data && data.hits.length > MAX_EVIDENCE && (
              <Text fontSize={12} type={'secondary'}>
                {t('preview.moreEvidence', { count: data.hits.length - MAX_EVIDENCE })}
              </Text>
            )}
          </Flexbox>
        </>
      )}
    </Flexbox>
  );
});

LessonPreview.displayName = 'ExpertiseLessonPreview';

export default LessonPreview;
