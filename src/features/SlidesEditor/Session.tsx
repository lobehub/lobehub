import type { Translations } from '@betteroffice/pptx-i18n';
import {
  type AutosaveState,
  type PptxAsyncEditorApi,
  PptxCommandProvider,
} from '@betteroffice/pptx-react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Center,
  DropdownMenu,
  Flexbox,
  Spin,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useSize } from 'ahooks';
import {
  DownloadIcon,
  EllipsisIcon,
  HistoryIcon,
  MessageSquareDiffIcon,
  PresentationIcon,
  XIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import type { SlidesDeck } from '@/services/slides';
import { sx } from '@/styles/sx';

import type { DeckSaver } from './deckSaver';
import EditorHost from './EditorHost';
import { editorSkin } from './editorSkin';
import ReviewPanel from './ReviewPanel';
import SaveStatus from './SaveStatus';
import Toolbar from './Toolbar';
import { useDeckActions } from './useDeckActions';
import { useDeckReview } from './useDeckReview';
import VersionHistory from './VersionHistory';

/** Below this the side panel would leave no room for the slide. */
const SIDE_PANEL_MIN_WIDTH = 760;

const AUTOSAVE = { idleMs: 400, maxMs: 5000 };

const styles = stylex.create({
  editor: { flex: '1', minHeight: 0, minWidth: 0, position: 'relative' },
  loading: { backgroundColor: cssVar.colorBgLayout, inset: 0, position: 'absolute', zIndex: 1 },
  panelBody: { flex: '1', minHeight: 0, overflowY: 'auto', padding: '12px', paddingBlockStart: 0 },
  panelBottom: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    flex: 'none',
    height: '45%',
  },
  panelSide: {
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: '1px',
    flex: 'none',
    width: '304px',
  },
  root: { backgroundColor: cssVar.colorBgContainer, height: '100%', minHeight: 0, width: '100%' },
  row: { flex: '1', minHeight: 0 },
});

type SidePanel = 'history' | 'review';

export interface SlidesSessionProps {
  bytes: Uint8Array;
  deck: SlidesDeck;
  initialSlide?: number;
  locale?: Translations;
  onDeckChange: (deck: SlidesDeck) => void;
  onDownload: (bytes: Uint8Array) => void;
  /** Open the latest version, dropping this session's unsaved changes. */
  onReload: () => void;
  onRestore: (version: number) => Promise<void>;
  onSlideChange: (slide: number) => void;
  /** The engine failed. `bytes` holds the work it could still hand over. */
  onStopped: (error: Error, bytes?: Uint8Array) => void;
  saver: DeckSaver;
}

/** One open copy of the deck. A different version mounts a new session. */
const SlidesSession = ({
  bytes,
  deck,
  initialSlide,
  locale,
  onDeckChange,
  onDownload,
  onReload,
  onRestore,
  onSlideChange,
  onStopped,
  saver,
}: SlidesSessionProps) => {
  const { t } = useTranslation('slides');
  const [api, setApi] = useState<PptxAsyncEditorApi>();
  const apiRef = useRef<PptxAsyncEditorApi>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<SidePanel | undefined>(
    deck.proposals.length > 0 ? 'review' : undefined,
  );
  const width = useSize(rootRef)?.width ?? 0;
  const side = width >= SIDE_PANEL_MIN_WIDTH;
  const status = useSyncExternalStore(saver.subscribe, saver.getStatus);
  const readOnly = !deck.canEdit || status === 'conflict';

  const { actions: deckActions, plugins } = useDeckActions(api);
  const review = useDeckReview({
    api,
    onDeckChange,
    proposals: deck.proposals,
    rootRef,
    saver,
  });
  const { proposals, sync } = review;
  const waiting = proposals.length;

  // A suggestion that arrives while the deck is open brings its panel along.
  const seen = useRef(waiting);
  useEffect(() => {
    if (waiting > seen.current) setPanel('review');
    seen.current = waiting;
  }, [waiting]);

  const syncTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(syncTimer.current), []);

  const handleChange = useCallback(() => {
    saver.setEditing(true);
    clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => void sync(), 600);
  }, [saver, sync]);

  const handleSaveState = useCallback(
    (state: AutosaveState) => saver.setEditing(state !== 'idle' && state !== 'saved'),
    [saver],
  );

  const handleSave = useCallback((next: Uint8Array) => saver.queue(next), [saver]);

  const handleReady = useCallback(
    (ready: PptxAsyncEditorApi) => {
      apiRef.current = ready;
      setApi(ready);
      saver.attach({ flushInput: () => ready.flushPendingInput(), save: () => ready.save() });
    },
    [saver],
  );

  const handleError = useCallback(
    (error: Error) => {
      const current = apiRef.current;
      if (!current) return onStopped(error);
      // One refused action, such as an unreadable picture; the deck is fine.
      if (!current.failure) return void console.error('[slides] editor:', error);
      current.recoverySave().then(
        (recovered) => onStopped(error, recovered.bytes),
        () => onStopped(error),
      );
    },
    [onStopped],
  );

  const trackSlide = () => {
    const thumbnails = [...(rootRef.current?.querySelectorAll('[data-slide-id]') ?? [])];
    const index = thumbnails.findIndex((item) => item.getAttribute('aria-current') === 'page');
    if (index >= 0) onSlideChange(index + 1);
  };

  const download = async () => onDownload(api ? await api.save() : bytes);

  const closePanel = () => {
    setPanel(undefined);
    void review.select();
  };
  const togglePanel = (next: SidePanel) => {
    if (panel === next) return closePanel();
    void review.select();
    setPanel(next);
  };

  const actions = (
    <>
      {deck.canEdit ? (
        <SaveStatus saver={saver} />
      ) : (
        <Text fontSize={12} type={'secondary'}>
          {t('readOnly')}
        </Text>
      )}
      {deck.canEdit && (
        <Badge count={waiting} size={'small'}>
          <ActionIcon
            active={panel === 'review'}
            aria-label={t('review.title')}
            icon={MessageSquareDiffIcon}
            size={'small'}
            title={t('review.title')}
            onClick={() => togglePanel('review')}
          />
        </Badge>
      )}
      <ActionIcon
        aria-label={t('toolbar.present')}
        disabled={!api}
        icon={PresentationIcon}
        size={'small'}
        title={t('toolbar.present')}
        onClick={() => void api?.commands.execute('slideshow', null)}
      />
      <DropdownMenu
        items={[
          {
            icon: HistoryIcon,
            key: 'history',
            label: t('history.title'),
            onClick: () => togglePanel('history'),
          },
          {
            icon: DownloadIcon,
            key: 'download',
            label: t('toolbar.download'),
            onClick: () => void download(),
          },
        ]}
      >
        <ActionIcon icon={EllipsisIcon} size={'small'} title={t('toolbar.more')} />
      </DropdownMenu>
    </>
  );

  return (
    <PptxCommandProvider commands={api?.commands ?? null}>
      <Flexbox {...sx(styles.root, editorSkin.root)} ref={rootRef} onClickCapture={trackSlide}>
        <Toolbar actions={actions} compact={!side} deck={deckActions} readOnly={readOnly} />
        {status === 'conflict' && (
          <Alert
            description={t('conflict.desc')}
            style={{ margin: 8, width: 'auto' }}
            title={t('conflict.title')}
            type={'warning'}
            action={
              <Flexbox horizontal gap={8}>
                <Button size={'small'} onClick={() => void download()}>
                  {t('conflict.download')}
                </Button>
                <Button size={'small'} type={'primary'} onClick={onReload}>
                  {t('conflict.reload')}
                </Button>
              </Flexbox>
            }
          />
        )}
        <Flexbox className={stylex.props(styles.row).className} horizontal={side}>
          <div {...stylex.props(styles.editor)}>
            {!api && (
              <Center className={stylex.props(styles.loading).className} gap={12}>
                <Spin size={'large'} />
              </Center>
            )}
            <EditorHost
              autosave={AUTOSAVE}
              file={bytes}
              fileName={deck.name}
              i18n={locale}
              initialSlide={initialSlide}
              plugins={plugins}
              readOnly={readOnly}
              saver={saver}
              showToolbar={false}
              onCrash={onStopped}
              onDocumentChange={handleChange}
              onError={handleError}
              onReady={handleReady}
              onSave={handleSave}
              onSaveState={handleSaveState}
            />
          </div>
          {panel && (
            <Flexbox
              className={stylex.props(side ? styles.panelSide : styles.panelBottom).className}
            >
              <Flexbox horizontal align={'center'} justify={'space-between'} padding={12}>
                <Text weight={500}>{t(panel === 'review' ? 'review.title' : 'history.title')}</Text>
                <ActionIcon
                  aria-label={t('toolbar.close')}
                  icon={XIcon}
                  size={'small'}
                  title={t('toolbar.close')}
                  onClick={closePanel}
                />
              </Flexbox>
              <div {...stylex.props(styles.panelBody)}>
                {panel === 'review' ? (
                  <ReviewPanel review={review} />
                ) : (
                  <VersionHistory
                    canEdit={deck.canEdit}
                    fileId={deck.fileId}
                    onRestore={onRestore}
                  />
                )}
              </div>
            </Flexbox>
          )}
        </Flexbox>
      </Flexbox>
    </PptxCommandProvider>
  );
};

export default SlidesSession;
