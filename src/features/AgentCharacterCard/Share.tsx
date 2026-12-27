'use client';

import type { AgentProfile } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import { Button, createModal, Flexbox, Spin, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { snapdom } from '@zumer/snapdom';
import { t as translate } from 'i18next';
import { CopyIcon, DownloadIcon } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Poster } from './Poster';
import { SHEET_IMAGE_STYLE } from './sheetPaper';

/** CSS pixels; the picture has twice as many. */
const POSTER_WIDTH = 1200;

const styles = stylex.create({
  // Laid out at its full size, outside the dialog and the page.
  offscreen: {
    position: 'fixed',
    insetBlockStart: 0,
    insetInlineStart: '-10000px',
    width: `${POSTER_WIDTH}px`,
    pointerEvents: 'none',
  },
  preview: {
    display: 'block',
    width: '100%',
    maxHeight: '64dvh',
    borderRadius: cssVar.borderRadiusLG,
    objectFit: 'contain',
  },
  stage: {
    aspectRatio: '5 / 4',
    maxHeight: '64dvh',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
  },
});

interface CharacterCardShareProps {
  meta: { name?: string | null; title?: string | null };
  paperColor: string;
  profile?: AgentProfile;
  sheet: string;
}

const readAsDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result as string));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(blob);
  });

/** The card as one picture: what is shown is the file that is copied or saved. */
const CharacterCardShare = memo<CharacterCardShareProps>(({ meta, paperColor, profile, sheet }) => {
  const { t } = useTranslation(['setting', 'common']);
  const posterRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [source, setSource] = useState<string>();
  const [picture, setPicture] = useState<{ blob: Blob; url: string }>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      // Revalidated, as for the paper colour: a cached `<img>` answer may lack the CORS headers.
      const response = await fetch(sheet, { cache: 'no-cache', signal: controller.signal });
      if (!response.ok) throw new Error(`The character sheet answered ${response.status}`);
      const url = await readAsDataUrl(await response.blob());
      if (!controller.signal.aborted) setSource(url);
    };
    load().catch((error) => {
      if (controller.signal.aborted) return;
      console.error('Failed to load the character sheet to share:', error);
      setFailed(true);
    });

    return () => controller.abort();
  }, [attempt, sheet]);

  useEffect(() => () => void (picture && URL.revokeObjectURL(picture.url)), [picture]);

  const capture = async () => {
    try {
      await document.fonts.ready;
      if (!posterRef.current) return;
      const blob = await snapdom.toBlob(posterRef.current, {
        placeholders: false,
        scale: 2,
        type: 'png',
      });
      setPicture({ blob, url: URL.createObjectURL(blob) });
    } catch (error) {
      console.error('Failed to draw the character card to share:', error);
      setFailed(true);
    }
  };

  const copy = async (blob: Blob) => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      toast.success(t('copySuccess', { ns: 'common' }));
    } catch (error) {
      console.error('Failed to copy the character card:', error);
      toast.error(t('copyFail', { ns: 'common' }));
    }
  };

  const download = (url: string) => {
    const link = document.createElement('a');
    link.download = `${agentDisplayName(meta) || 'character-card'}.png`;
    link.href = url;
    link.click();
  };

  if (failed)
    return (
      <Flexbox align={'center'} gap={12} paddingBlock={32}>
        <Text type={'secondary'}>{t('characterCard.share.failed')}</Text>
        <Button
          variant={'secondary'}
          onClick={() => {
            setFailed(false);
            setSource(undefined);
            setAttempt((value) => value + 1);
          }}
        >
          {t('retry', { ns: 'common' })}
        </Button>
      </Flexbox>
    );

  return (
    <Flexbox gap={16}>
      {picture ? (
        <img
          alt={t('characterCard.sheetAlt', { name: agentDisplayName(meta) })}
          src={picture.url}
          {...stylex.props(styles.preview)}
        />
      ) : (
        <Flexbox align={'center'} justify={'center'} {...stylex.props(styles.stage)}>
          <Spin size="large" variant="network" />
        </Flexbox>
      )}
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button
          disabled={!picture}
          icon={DownloadIcon}
          variant={'secondary'}
          onClick={() => picture && download(picture.url)}
        >
          {t('characterCard.share.download')}
        </Button>
        <Button
          disabled={!picture}
          icon={CopyIcon}
          type={'primary'}
          onClick={() => picture && void copy(picture.blob)}
        >
          {t('characterCard.share.copy')}
        </Button>
      </Flexbox>
      {source && !picture ? (
        <div aria-hidden {...stylex.props(styles.offscreen)}>
          <div ref={posterRef}>
            <Poster
              readOnly
              meta={meta}
              paperColor={paperColor}
              profile={profile}
              picture={
                <img
                  alt={''}
                  src={source}
                  style={{ ...SHEET_IMAGE_STYLE, display: 'block', height: 'auto' }}
                  onLoad={() => void capture()}
                />
              }
              onSave={() => Promise.resolve()}
            />
          </div>
        </div>
      ) : null}
    </Flexbox>
  );
});

CharacterCardShare.displayName = 'CharacterCardShare';

export const openCharacterCardShare = (props: CharacterCardShareProps) =>
  createModal({
    content: <CharacterCardShare {...props} />,
    footer: null,
    maskClosable: true,
    title: translate('characterCard.share.title', { ns: 'setting' }),
    width: 'min(92vw, 720px)',
  });
