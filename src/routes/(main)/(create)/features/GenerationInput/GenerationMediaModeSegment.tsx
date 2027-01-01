'use client';

import {
  Flexbox,
  Icon,
  Segmented,
  type SegmentedOptions,
  Select,
  type SelectProps,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ImageIcon, Music, Video } from 'lucide-react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { densityTokens } from '@/styles/density.stylex';

type GenerationMediaMode = 'image' | 'music' | 'video';

const MODE_PATHS: Record<GenerationMediaMode, string> = {
  image: '/image',
  music: '/music',
  video: '/video',
};

export interface GenerationMediaModeSegmentProps {
  /** `hero`: large labeled headline select. `toolbar`: compact icon-only toggle group. */
  layout?: 'hero' | 'toolbar';
  mode: GenerationMediaMode;
}

const COMPACT = ':is(html[data-density="compact"] *)';

const styles = stylex.create({
  heroSelect: { width: 'auto', fontSize: 'inherit', lineHeight: 1.2 },
  heroText: {
    fontSize: densityTokens['--lobe-density-heading-font-size'],
    fontWeight: 600,
    lineHeight: 1.2,
  },
  toolbarItem: {
    width: { default: '30px', [COMPACT]: '26px' },
    height: { default: '30px', [COMPACT]: '26px' },
    paddingInline: 0,
  },
  toolbarLabel: { display: 'none' },
});

const GenerationMediaModeSegment = memo<GenerationMediaModeSegmentProps>(
  ({ mode, layout = 'toolbar' }) => {
    const { t } = useTranslation('common');
    const navigate = useWorkspaceAwareNavigate();
    const isHero = layout === 'hero';

    const heroOptions = useMemo<SelectProps['options']>(
      () => [
        {
          label: (
            <Flexbox horizontal align="center" gap={8}>
              <span {...stylex.props(styles.heroText)}>{t('tab.image')}</span>
            </Flexbox>
          ),
          value: 'image',
        },
        {
          label: (
            <Flexbox horizontal align="center" gap={8}>
              <span {...stylex.props(styles.heroText)}>{t('tab.video')}</span>
            </Flexbox>
          ),
          value: 'video',
        },
        {
          label: (
            <Flexbox horizontal align="center" gap={8}>
              <span {...stylex.props(styles.heroText)}>{t('tab.music')}</span>
            </Flexbox>
          ),
          value: 'music',
        },
      ],
      [t],
    );

    const toolbarOptions = useMemo<SegmentedOptions<GenerationMediaMode>>(
      () => [
        {
          icon: <Icon icon={ImageIcon} size={ICON_SIZE.md} />,
          label: t('tab.image'),
          title: t('tab.image'),
          value: 'image',
        },
        {
          icon: <Icon icon={Video} size={ICON_SIZE.md} />,
          label: t('tab.video'),
          title: t('tab.video'),
          value: 'video',
        },
        {
          icon: <Icon icon={Music} size={ICON_SIZE.md} />,
          label: t('tab.music'),
          title: t('tab.music'),
          value: 'music',
        },
      ],
      [t],
    );

    const labelRender: SelectProps['labelRender'] = useCallback(
      (props: any) => {
        const v = String((props as { value?: string }).value ?? '');
        const text =
          v === 'video' ? t('tab.video') : v === 'music' ? t('tab.music') : t('tab.image');
        return (
          <span
            style={{
              fontSize: 'inherit',
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            {text}
          </span>
        );
      },
      [t],
    );

    const handleChange = useCallback(
      (value: string) => {
        if (value === mode) return;
        navigate(MODE_PATHS[value as GenerationMediaMode] ?? '/image');
      },
      [mode, navigate],
    );

    if (!isHero)
      return (
        <Segmented<GenerationMediaMode>
          options={toolbarOptions}
          size={'small'}
          value={mode}
          classNames={{
            item: stylex.props(styles.toolbarItem).className,
            itemLabel: stylex.props(styles.toolbarLabel).className,
          }}
          onChange={handleChange}
        />
      );

    return (
      <Select
        className={stylex.props(styles.heroSelect).className}
        labelRender={labelRender}
        options={heroOptions}
        popupMatchSelectWidth={false}
        size={'large'}
        value={mode}
        variant={'borderless'}
        onChange={handleChange}
      />
    );
  },
);

GenerationMediaModeSegment.displayName = 'GenerationMediaModeSegment';

export default GenerationMediaModeSegment;
