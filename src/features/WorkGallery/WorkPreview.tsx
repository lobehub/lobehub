'use client';

import type { WorkSummaryItem } from '@lobechat/types';
import { Github } from '@lobehub/icons';
import {
  Center,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- lightningcss folds the constant color-mix stops and 0% offsets of the cover spotlight in StyleX output
  createStaticStyles,
  Flexbox,
  Tag,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckCircle2Icon, GitPullRequestIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { getCollectionCoverUrl, getWorkTypeDescriptor } from '@/features/Work/descriptors';
import LinearIcon from '@/features/Work/icons/LinearIcon';
import { sx } from '@/styles/sx';

// The original cover spotlight, kept verbatim: in StyleX, lightningcss would rewrite its
// color-mix stops to rgba() and 0% to 0, which changes the computed background-image
// and the dark box-shadow.
const fallback = createStaticStyles(({ css, cssVar }) => ({
  cover: css`
    /* A white top spotlight keeps the flat fill from reading dull. Light and
       dark need different intensities: on the light grey fill the highlight
       must be near-opaque white to register at all, while in dark mode a few
       percent of white already lifts the surface. */
    background:
      radial-gradient(
        140% 110% at 50% 0%,
        color-mix(in srgb, #fff 85%, transparent) 0%,
        color-mix(in srgb, #fff 30%, transparent) 45%,
        transparent 75%
      ),
      ${cssVar.colorFillTertiary};
    box-shadow: inset 0 1px 0 #fff;

    [data-theme='dark'] & {
      background:
        radial-gradient(
          140% 110% at 50% 0%,
          color-mix(in srgb, #fff 10%, transparent) 0%,
          transparent 65%
        ),
        ${cssVar.colorFillQuaternary};
      box-shadow: inset 0 1px 0 color-mix(in srgb, #fff 12%, transparent);
    }
  `,
}));

const styles = stylex.create({
  cover: {
    position: 'relative',
    overflow: 'hidden',
    height: 'clamp(160px, 15vw, 220px)',
    margin: 7,
    borderRadius: 11,
  },
  coverBadge: {
    position: 'absolute',
    zIndex: 2,
    insetBlockStart: 9,
    insetInlineStart: 9,
    overflow: 'hidden',
    display: 'grid',
    placeItems: 'center',
    width: 34,
    height: 34,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 10,
    color: cssVar.colorText,
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgElevated} 88%, transparent)`,
    backgroundImage: 'none',
    backdropFilter: 'blur(12px)',
  },
  coverBadgeTile: {
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadius,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    backdropFilter: 'none',
  },
  coverBadgeTileFill: {
    display: 'block',
    width: '100%',
    height: '100%',
  },
  collectionImage: {
    position: 'absolute',
    inset: 0,
    display: 'block',
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  },
  grid: {
    position: 'absolute',
    inset: 0,
    opacity: 0.22,
    backgroundImage: `linear-gradient(${cssVar.colorBorderSecondary} 1px, transparent 1px), linear-gradient(90deg, ${cssVar.colorBorderSecondary} 1px, transparent 1px)`,
    backgroundSize: '20px 20px',
  },
  linearBody: {
    padding: 20,
  },
  linearId: {
    fontSize: 10,
    fontWeight: 650,
    color: cssVar.colorTextTertiary,
    letterSpacing: '0.04em',
  },
  linearTitle: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    marginBlockStart: 7,
    fontSize: 13,
    fontWeight: 700,
    lineHeight: 1.4,
  },
  mockWindow: {
    position: 'absolute',
    inset: 26,
    overflow: 'hidden',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 9,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  previewDescription: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    marginBlockStart: 8,
    fontSize: 9,
    lineHeight: 1.55,
    color: cssVar.colorTextSecondary,
  },
  previewBody: {
    boxSizing: 'border-box',
    height: '100%',
    paddingBlockStart: 20,
    paddingBlockEnd: 28,
    paddingInline: 20,
  },
  previewIdentifier: {
    fontSize: 9,
    fontWeight: 650,
    color: cssVar.colorTextTertiary,
  },
  previewTitle: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    marginBlockStart: 7,
    fontSize: 12,
    fontWeight: 700,
    lineHeight: 1.45,
  },
  status: {
    position: 'absolute',
    zIndex: 2,
    insetBlockStart: 12,
    insetInlineEnd: 12,
  },
  taskBody: {
    padding: 20,
  },
});

const getStatusColor = (status?: string | null) => {
  const normalized = status?.toLowerCase();
  if (!normalized) return undefined;
  if (normalized.includes('done') || normalized.includes('complete') || normalized === 'merged')
    return 'success';
  if (normalized.includes('review') || normalized.includes('progress')) return 'warning';
  if (normalized.includes('open') || normalized.includes('todo')) return 'info';
  return undefined;
};

interface WorkPreviewProps {
  item: WorkSummaryItem;
  title: string;
}

const WorkPreview = memo<WorkPreviewProps>(({ item, title }) => {
  const { t } = useTranslation('file');
  const { t: tTopic } = useTranslation('topic');
  const descriptor = getWorkTypeDescriptor(item);
  const DescriptorIcon = descriptor.getIcon(item);
  const isTileIcon = descriptor.isTileIcon?.(item) ?? false;
  // The PR state is drawn by its glyph; the description no longer falls back to it.
  const stateLabelKey = descriptor.getStateLabelKey?.(item);
  const description = descriptor.getDescription(item);
  const identifier = descriptor.getIdentifier(item);
  const displayIdentifier =
    item.resourceType.startsWith('github_') && identifier?.includes('#')
      ? `#${identifier.split('#').at(-1)}`
      : identifier;
  const previewIdentifier =
    item.resourceType === 'document' ? t('work.type.document') : displayIdentifier;
  const isGithub = item.resourceType.startsWith('github_');
  const isLinear = item.resourceType.startsWith('linear_');
  const taskStatus = item.resourceType === 'task' ? item.task.status : null;
  const status = item.status || taskStatus;
  const collectionCover = item.type === 'collection' ? getCollectionCoverUrl(item) : null;

  if (collectionCover)
    return (
      <div {...sx(styles.cover, fallback.cover)}>
        <img alt={title} src={collectionCover} {...stylex.props(styles.collectionImage)} />
        <div {...stylex.props(styles.coverBadge)}>
          <DescriptorIcon size={ICON_SIZE.lg} />
        </div>
      </div>
    );

  return (
    <div {...sx(styles.cover, fallback.cover)}>
      <div {...stylex.props(styles.grid)} />
      <div {...stylex.props(styles.mockWindow)}>
        {isLinear ? (
          <div {...stylex.props(styles.linearBody)}>
            <Flexbox horizontal align={'center'} justify={'space-between'}>
              <span {...stylex.props(styles.linearId)}>{identifier}</span>
            </Flexbox>
            <div {...stylex.props(styles.linearTitle)}>{title}</div>
            <div {...stylex.props(styles.previewDescription)}>{description}</div>
          </div>
        ) : item.resourceType === 'task' ? (
          <Flexbox className={stylex.props(styles.taskBody).className} gap={10}>
            <Flexbox horizontal align={'center'} gap={8}>
              <CheckCircle2Icon color={cssVar.colorSuccess} size="1em" />
              <Text strong>{title}</Text>
            </Flexbox>
            <div {...stylex.props(styles.previewDescription)}>{description}</div>
          </Flexbox>
        ) : (
          <div {...stylex.props(styles.previewBody)}>
            <Flexbox horizontal align={'center'} gap={6}>
              {item.resourceType === 'github_pull_request' &&
                (stateLabelKey ? (
                  <Center title={tTopic(stateLabelKey)}>
                    <DescriptorIcon size={ICON_SIZE.xxs} />
                  </Center>
                ) : (
                  <GitPullRequestIcon color={cssVar.colorTextTertiary} size={ICON_SIZE.xxs} />
                ))}
              <span {...stylex.props(styles.previewIdentifier)}>
                {previewIdentifier || item.resourceType}
              </span>
            </Flexbox>
            <div {...stylex.props(styles.previewTitle)}>{title}</div>
            <div {...stylex.props(styles.previewDescription)}>{description}</div>
          </div>
        )}
      </div>
      <div {...stylex.props(styles.coverBadge, isTileIcon && styles.coverBadgeTile)}>
        {isGithub ? (
          <Github size={ICON_SIZE.lg} />
        ) : isLinear ? (
          <LinearIcon size={ICON_SIZE.lg} />
        ) : isTileIcon ? (
          <DescriptorIcon className={stylex.props(styles.coverBadgeTileFill).className} />
        ) : (
          <DescriptorIcon size={ICON_SIZE.lg} />
        )}
      </div>
      {!isLinear && !isGithub && status && (
        <Tag
          className={stylex.props(styles.status).className}
          color={getStatusColor(status)}
          size={'small'}
        >
          {status}
        </Tag>
      )}
    </div>
  );
});

WorkPreview.displayName = 'WorkPreview';

export default WorkPreview;
