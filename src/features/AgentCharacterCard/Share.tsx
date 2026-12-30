'use client';

import type { AgentProfile } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import { Button, createModal, Flexbox, Spin, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { snapdom } from '@zumer/snapdom';
import { t as translate } from 'i18next';
import { CopyIcon, DownloadIcon, Share2Icon } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';
import { isMobileSurface } from '@/utils/mobileSurface';

import { Poster } from './Poster';
import { SHEET_IMAGE_STYLE } from './sheetPaper';

/**
 * CSS pixels, and how many pixels of the picture stand for one. A phone gets the narrow layout: the
 * wide one would be too small to read there.
 */
const POSTER = {
  narrow: { scale: 3, width: 480 },
  wide: { scale: 2, width: 1200 },
};

const styles = stylex.create({
  // Laid out at its full size, outside the dialog and the page.
  offscreen: {
    position: 'fixed',
    insetBlockStart: 0,
    insetInlineStart: '-10000px',
    pointerEvents: 'none',
    // The drawing cannot reach the web font of the app: laid out in it, lines would break elsewhere
    // in the picture and run over each other.
    fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  },
  preview: {
    display: 'block',
    maxWidth: '100%',
    maxHeight: '64dvh',
    marginInline: 'auto',
    borderRadius: cssVar.borderRadiusLG,
  },
  stage: {
    maxHeight: '64dvh',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  stageNarrow: { aspectRatio: '2 / 3' },
  stageWide: { aspectRatio: '5 / 4' },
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

/** Hands the picture to the apps of the phone, whose sheet also saves it to the photos. */
const asSharedFile = (blob: Blob, name: string) => {
  const data = { files: [new File([blob], name, { type: blob.type })] };
  return navigator.canShare?.(data) ? data : undefined;
};

/** The card as one picture: what is shown is the file that is copied or saved. */
const CharacterCardShare = memo<CharacterCardShareProps>(({ meta, paperColor, profile, sheet }) => {
  const { t } = useTranslation(['setting', 'common']);
  const posterRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [source, setSource] = useState<string>();
  const [picture, setPicture] = useState<{ blob: Blob; url: string }>();
  const [failed, setFailed] = useState(false);
  const mobile = isMobileSurface();
  const poster = mobile ? POSTER.narrow : POSTER.wide;
  const fileName = `${agentDisplayName(meta) || 'character-card'}.png`;
  const shared = mobile && picture ? asSharedFile(picture.blob, fileName) : undefined;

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
        // The scale alone sets the size: times the density of a phone it is more than its
        // browser can draw.
        dpr: 1,
        placeholders: false,
        scale: poster.scale,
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

  const share = async (data: ShareData) => {
    try {
      await navigator.share(data);
    } catch (error) {
      // Closing the sheet is an answer too.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Failed to share the character card:', error);
      toast.error(t('characterCard.share.sendFailed'));
    }
  };

  const download = (url: string) => {
    const link = document.createElement('a');
    link.download = fileName;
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
        <Flexbox
          align={'center'}
          justify={'center'}
          {...stylex.props(styles.stage, mobile ? styles.stageNarrow : styles.stageWide)}
        >
          <Spin size="large" variant="network" />
        </Flexbox>
      )}
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button
          block={mobile}
          disabled={!picture}
          icon={DownloadIcon}
          variant={'secondary'}
          onClick={() => picture && download(picture.url)}
        >
          {t('characterCard.share.download')}
        </Button>
        {shared ? (
          <Button block icon={Share2Icon} type={'primary'} onClick={() => void share(shared)}>
            {t('characterCard.share.send')}
          </Button>
        ) : (
          <Button
            block={mobile}
            disabled={!picture}
            icon={CopyIcon}
            type={'primary'}
            onClick={() => picture && void copy(picture.blob)}
          >
            {t('characterCard.share.copy')}
          </Button>
        )}
      </Flexbox>
      {source && !picture ? (
        <div aria-hidden {...sx(styles.offscreen, { width: poster.width })}>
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
