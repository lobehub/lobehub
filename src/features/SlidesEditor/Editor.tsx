'use client';

import type { Translations } from '@betteroffice/pptx-i18n';
import { FileSource, MAX_SLIDES_FILE_BYTES } from '@lobechat/types';
import { Center, Spin, toast } from '@lobehub/ui';
import { nanoid } from 'nanoid';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { toSameOriginFileProxyUrl } from '@/features/FileViewer/fileProxyUrl';
import { type SlidesDeck, slidesService } from '@/services/slides';
import { useFileStore } from '@/store/file';

import { finishSaving, waitForClosingSaves } from './closingSaves';
import { DeckSaver } from './deckSaver';
import { loadEditorLocale } from './editorLocale';
import { deckReplica } from './replica';
import SlidesSession from './Session';
import { useAgentDeckRevision } from './useAgentDeckRevision';
import { useSlidesDeck } from './useSlidesDeck';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

interface OpenDeck {
  bytes: Uint8Array;
  /** Every file this session loaded or saved; any other one came from elsewhere. */
  files: Set<string>;
  key: string;
  saver: DeckSaver;
}

class DeckTooLargeError extends Error {}

const errorCode = (error: unknown) =>
  (error as { data?: { code?: string } } | undefined)?.data?.code;

const isConflict = (error: unknown) => errorCode(error) === 'CONFLICT';

const isPermanent = (error: unknown) =>
  error instanceof DeckTooLargeError ||
  ['BAD_REQUEST', 'FORBIDDEN', 'NOT_FOUND'].includes(errorCode(error) ?? '');

const loadBytes = async (deck: SlidesDeck) => {
  const response = await fetch(toSameOriginFileProxyUrl(deck.url));
  if (!response.ok) throw new Error(`Failed to load the deck: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

const downloadBytes = (bytes: Uint8Array, name: string) => {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: PPTX_MIME }));
  const anchor = globalThis.document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

interface SlidesEditorProps {
  /** Shown when the deck cannot be opened for editing: the read-only preview. */
  fallback: ReactNode;
  fileId: string;
}

const SlidesEditor = ({ fallback, fileId }: SlidesEditorProps) => {
  const { i18n, t } = useTranslation('slides');
  const { data: deck, error, revalidate: refresh } = useSlidesDeck(fileId);
  const [open, setOpen] = useState<OpenDeck>();
  const [loadError, setLoadError] = useState<unknown>();
  const [unsupported, setUnsupported] = useState(false);
  const [locale, setLocale] = useState<Translations>();
  const slide = useRef(1);
  const deckName = useRef('Slides.pptx');
  const restarts = useRef(0);

  useEffect(() => {
    let active = true;
    void loadEditorLocale(i18n.language, t).then((next) => active && setLocale(next));
    return () => {
      active = false;
    };
  }, [i18n.language, t]);

  // The agent works on the server; look again when it finishes a slides call.
  const revision = useAgentDeckRevision();
  useEffect(() => {
    if (revision > 0) void refresh();
  }, [refresh, revision]);

  const setDeck = useCallback(
    (next: SlidesDeck) => void deckReplica.update(fileId, () => next),
    [fileId],
  );

  const createSession = useCallback(
    (source: SlidesDeck, bytes: Uint8Array): OpenDeck => {
      const sessionId = nanoid();
      const files = new Set([source.fileId]);
      let uploaded: { bytes: Uint8Array; id: string } | undefined;

      const saver = new DeckSaver({
        fileId: source.fileId,
        isConflict,
        isPermanent,
        save: async ({ bytes: next, decision, expectedFileId }) => {
          if (next.byteLength > MAX_SLIDES_FILE_BYTES) {
            toast.error({
              description: t('save.tooLarge.desc'),
              id: `slides-too-large-${sessionId}`,
              title: t('save.tooLarge.title'),
            });
            throw new DeckTooLargeError('The deck is over 50 MB.');
          }
          // A retry reuses what already arrived.
          if (uploaded?.bytes !== next) {
            const file = new File([next.slice()], source.name, { type: PPTX_MIME });
            const result = await useFileStore.getState().uploadWithProgress({
              file,
              skipCheckFileType: true,
              source: FileSource.Slides,
            });
            if (!result) throw new Error('The deck could not be uploaded.');
            uploaded = { bytes: next, id: result.id };
          }
          files.add(uploaded.id);
          const saved = await slidesService.save({
            decision,
            expectedFileId,
            fileId: uploaded.id,
            sessionId,
          });
          files.add(saved.fileId);
          setDeck(saved);
          return saved.fileId;
        },
      });
      return { bytes, files, key: sessionId, saver };
    },
    [setDeck, t],
  );

  const openDeck = useCallback(
    async (
      source: SlidesDeck,
      previous: {
        /** A session whose unsaved changes the user gave up. */
        abandon?: OpenDeck;
        /** A session to leave alone if the user changed something meanwhile. */
        replace?: OpenDeck;
      } = {},
    ): Promise<boolean> => {
      setLoadError(undefined);
      try {
        const bytes = await loadBytes(source);
        if (previous.replace) {
          await previous.replace.saver.collectPending();
          if (previous.replace.saver.hasUnsavedChanges()) return false;
        }
        previous.abandon?.saver.abandon();
        setOpen(createSession(source, bytes));
        return true;
      } catch (cause) {
        setLoadError(cause);
        return false;
      }
    },
    [createSession],
  );

  useEffect(() => {
    if (deck) deckName.current = deck.name;
  }, [deck]);

  const currentFileId = deck?.fileId;
  const opened = useRef<OpenDeck>(undefined);
  opened.current = open;
  const loading = useRef<string>(undefined);
  useEffect(() => {
    if (!deck || !currentFileId) return;
    const session = opened.current;
    // Unsaved work stays on screen; its save reports the conflict.
    if (session && (session.files.has(currentFileId) || session.saver.hasUnsavedChanges())) return;
    if (loading.current === currentFileId) return;
    loading.current = currentFileId;
    void (async () => {
      let source = deck;
      if (!session && (await waitForClosingSaves())) {
        // This deck may have been closed a moment ago, with changes on the way.
        source = await slidesService.getDeck(fileId).catch(() => deck);
        loading.current = source.fileId;
        if (source !== deck) setDeck(source);
      }
      const loaded = await openDeck(source, { replace: session });
      loading.current = undefined;
      if (session && loaded) toast.info(t('reload.done'));
    })();
  }, [currentFileId, deck, fileId, openDeck, setDeck, t]);

  // Send what is left when the editor closes, and hold the tab until it is out.
  useEffect(() => {
    if (!open) return;
    const { saver } = open;
    const guard = (event: BeforeUnloadEvent) => {
      if (saver.hasUnsavedChanges()) event.preventDefault();
    };
    const retry = () => {
      if (saver.getStatus() === 'error') void saver.flush();
    };
    globalThis.addEventListener('beforeunload', guard);
    globalThis.addEventListener('online', retry);
    return () => {
      globalThis.removeEventListener('beforeunload', guard);
      globalThis.removeEventListener('online', retry);
      void finishSaving(saver, (failure) => {
        const copy = saver.getUnsavedBytes();
        toast.error({
          actions: copy && [
            {
              label: t('conflict.download'),
              onClick: () => downloadBytes(copy, deckName.current),
            },
          ],
          description: t(`save.closed.${failure}`),
          duration: 15_000,
          title: t('save.closed.title', { name: deckName.current }),
        });
      });
    };
  }, [open, t]);

  const reload = async () => {
    const latest = await slidesService.getDeck(fileId);
    await openDeck(latest, { abandon: open });
    setDeck(latest);
  };

  const restore = async (version: number) => {
    if (!open) return;
    await open.saver.settle();
    const restored = await slidesService.restoreVersion({
      expectedFileId: open.saver.fileId,
      version,
    });
    await openDeck(restored);
    setDeck(restored);
  };

  const handleStopped = (cause: Error, bytes?: Uint8Array) => {
    console.error('[slides] editor stopped:', cause);
    if (!open || !bytes || restarts.current >= 2) return setUnsupported(true);
    restarts.current += 1;
    open.saver.queue(bytes);
    setOpen({ ...open, bytes, key: nanoid() });
    toast.info(t('error.stopped'));
  };

  if (unsupported || (error && !deck)) return fallback;
  if (loadError && !open) {
    return (
      <Center height={'100%'} width={'100%'}>
        <AsyncError
          error={loadError}
          variant={'block'}
          onRetry={() => deck && void openDeck(deck)}
        />
      </Center>
    );
  }
  if (!deck || !open) {
    return (
      <Center height={'100%'} width={'100%'}>
        <Spin size={'large'} />
      </Center>
    );
  }

  return (
    <SlidesSession
      bytes={open.bytes}
      deck={deck}
      initialSlide={slide.current}
      key={open.key}
      locale={locale}
      saver={open.saver}
      onDeckChange={setDeck}
      onDownload={(bytes) => downloadBytes(bytes, deck.name)}
      onReload={() => void reload()}
      onRestore={restore}
      onStopped={handleStopped}
      onSlideChange={(next) => {
        slide.current = next;
      }}
    />
  );
};

export default SlidesEditor;
