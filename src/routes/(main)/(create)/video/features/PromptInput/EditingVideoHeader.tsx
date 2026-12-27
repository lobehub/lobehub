'use client';

import { ActionIcon, createStaticStyles, Flexbox, Image, Text } from '@lobehub/ui';
import { LocateFixedIcon, SquarePenIcon, VideoIcon, XIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useDensityTokens } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

const styles = createStaticStyles(({ css, cssVar }) => ({
  container: css`
    margin-block-end: 4px;
    padding-block: ${densityVars.spaceSm};
    padding-inline: 8px;
    border-block-end: 1px solid ${cssVar.colorBorderSecondary};
  `,
  locate: css`
    position: absolute;
    inset: 0;

    display: flex;
    align-items: center;
    justify-content: center;

    color: ${cssVar.colorTextLightSolid};

    opacity: 0;
    background: ${cssVar.colorBgMask};

    transition: opacity 0.15s ${cssVar.motionEaseInOut};
  `,
  preview: css`
    cursor: pointer;

    position: relative;

    overflow: hidden;
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 72px;
    height: 44px;
    border-radius: 6px;

    background: ${cssVar.colorFillSecondary};
    box-shadow: 0 0 0 2px ${cssVar.colorPrimary};

    &:hover > span {
      opacity: 1;
    }

    html[data-density='compact'] & {
      width: 64px;
      height: 40px;
    }
  `,
  title: css`
    font-size: 13px;
    color: ${cssVar.colorPrimary};
  `,
}));

interface EditingVideoHeaderProps {
  coverUrl?: string;
  onCancel: () => void;
  onLocate: () => void;
  prompt?: string;
  version: number;
}

const EditingVideoHeader = memo<EditingVideoHeaderProps>(
  ({ coverUrl, prompt, version, onCancel, onLocate }) => {
    const { t } = useTranslation('video');
    const { spaceBase } = useDensityTokens();

    return (
      <Flexbox horizontal align={'center'} className={styles.container} gap={spaceBase}>
        <div
          className={styles.preview}
          role={'button'}
          // `role="button"` alone leaves it unreachable: it has to take focus and
          // answer Enter / Space the way a real button does.
          tabIndex={0}
          title={t('generation.version.locateSource')}
          onClick={onLocate}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            onLocate();
          }}
        >
          {coverUrl ? (
            <Image
              alt=""
              preview={false}
              src={coverUrl}
              style={{ height: '100%', objectFit: 'cover', width: '100%' }}
            />
          ) : (
            <VideoIcon size={ICON_SIZE.lg} />
          )}
          <span className={styles.locate}>
            <LocateFixedIcon size={ICON_SIZE.md} />
          </span>
        </div>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} className={styles.title} gap={6}>
            <SquarePenIcon size="1em" />
            <Text fontSize={13} style={{ color: 'inherit' }} weight={500}>
              {t('generation.editing.title', { version: String(version) })}
            </Text>
          </Flexbox>
          <Text ellipsis fontSize={12} title={prompt} type={'secondary'}>
            {prompt || t('generation.editing.hint')}
          </Text>
        </Flexbox>
        <ActionIcon
          icon={XIcon}
          size={'small'}
          title={t('generation.editing.cancelHint')}
          onClick={onCancel}
        />
      </Flexbox>
    );
  },
);

EditingVideoHeader.displayName = 'EditingVideoHeader';

export default EditingVideoHeader;
