import { type PptxAsyncEditorApi, PptxCommandAdmissionError } from '@betteroffice/pptx-react';
import {
  compileSlideEdits,
  SlideEditError,
  type SlideImageMap,
} from '@lobechat/builtin-tool-slides/deck';
import type { SlideChange, SlidesProposal } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useSingleton } from '@/hooks/useSingleton';
import { type SlidesDeck, slidesService } from '@/services/slides';

import type { DeckSaver } from './deckSaver';

/** `stale`: the user changed the same content since, so it cannot be applied. */
export type ReviewState = 'ready' | 'stale';

export interface DeckReview {
  accept: (ids: string[]) => Promise<void>;
  busy: boolean;
  /** What each suggestion would change in the deck as it is now. */
  changes: Record<string, SlideChange[]>;
  proposals: SlidesProposal[];
  reject: (id: string) => Promise<void>;
  select: (id?: string) => Promise<void>;
  selectedId?: string;
  states: Record<string, ReviewState>;
  /** Check the suggestions against the deck as it is now. */
  sync: () => Promise<void>;
}

interface DeckReviewOptions {
  api?: PptxAsyncEditorApi;
  onDeckChange: (deck: SlidesDeck) => void;
  proposals: SlidesProposal[];
  rootRef: RefObject<HTMLElement | null>;
  saver: DeckSaver;
}

const NO_IMAGES: SlideImageMap = {};

/**
 * A slide that is only suggested has no number to go to yet. The comparison
 * lists it in the slide strip a moment after it is switched on.
 */
const openSuggestedSlide = async (root: HTMLElement | null) => {
  for (let frame = 0; frame < 30; frame++) {
    const slide = root?.querySelector<HTMLElement>('[data-testid="pptx-proposal-slide-inserted"]');
    if (slide) return slide.click();
    await new Promise(requestAnimationFrame);
  }
};

/**
 * Agent suggestions inside an editing session. They are stored as edits on
 * stable references, and compiled here against the live deck, so they follow
 * the user's own changes instead of overwriting them.
 */
export const useDeckReview = ({
  api,
  onDeckChange,
  proposals: pending,
  rootRef,
  saver,
}: DeckReviewOptions): DeckReview => {
  const { t } = useTranslation('slides');
  const [states, setStates] = useState<Record<string, ReviewState>>({});
  const [changes, setChanges] = useState<Record<string, SlideChange[]>>({});
  const [decided, setDecided] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  /** Stored proposal id → the kernel's id for it in this session. */
  const sessionIds = useSingleton(() => new Map<string, string>());
  const images = useSingleton(() => new Map<string, SlideImageMap>());

  const proposals = useMemo(
    () => pending.filter(({ id }) => !decided.includes(id)),
    [decided, pending],
  );
  const latest = useRef(proposals);
  latest.current = proposals;

  const loadImages = useCallback(
    async (proposal: SlidesProposal) => {
      if (!proposal.edits.some(({ op }) => op === 'addImage')) return NO_IMAGES;
      const known = images.get(proposal.id);
      if (known) return known;
      const loaded = await slidesService.getProposalImages(saver.fileId, proposal.id);
      images.set(proposal.id, loaded);
      return loaded;
    },
    [saver],
  );

  const runSync = useCallback(async () => {
    if (!api || (latest.current.length === 0 && sessionIds.size === 0)) return;
    const access = await api.handleAsync();
    const known = new Map((await access.listProposals()).map((item) => [item.id, item]));
    const next: Record<string, ReviewState> = {};
    const nextChanges: Record<string, SlideChange[]> = {};
    let changed = false;

    const drop = async (id: string) => {
      const sessionId = sessionIds.get(id);
      if (!sessionId) return;
      sessionIds.delete(id);
      if (!known.has(sessionId)) return;
      await access.rejectProposal(sessionId);
      changed = true;
    };

    const current = latest.current;
    for (const id of sessionIds.keys()) {
      if (!current.some((proposal) => proposal.id === id)) await drop(id);
    }

    for (const proposal of current) {
      const sessionId = sessionIds.get(proposal.id);
      const session = sessionId ? known.get(sessionId) : undefined;
      try {
        const compiled = compileSlideEdits(
          await access.snapshot(),
          proposal.edits,
          await loadImages(proposal),
        );
        nextChanges[proposal.id] = compiled.changes;
        next[proposal.id] = 'ready';
        if (session && session.staleTargets.length === 0) continue;
        await drop(proposal.id);
        const created = await access.propose(
          proposal.agentId ?? 'agent',
          proposal.summary,
          compiled.edits,
        );
        sessionIds.set(proposal.id, created.id);
        changed = true;
      } catch (error) {
        if (!(error instanceof SlideEditError)) console.error('[slides] review failed:', error);
        await drop(proposal.id);
        next[proposal.id] = 'stale';
      }
    }

    if (changed) await api.refreshProposals();
    setStates(next);
    setChanges(nextChanges);
  }, [api, loadImages]);

  // Kernel calls of two runs must not interleave.
  const queue = useRef<Promise<unknown>>(undefined);
  const serial = useCallback(<T>(run: () => Promise<T>): Promise<T> => {
    const result = (queue.current ?? Promise.resolve()).then(run, run);
    queue.current = result.catch(() => {});
    return result;
  }, []);

  const sync = useCallback(async () => {
    for (;;) {
      try {
        return await serial(runSync);
      } catch (error) {
        // The user is dragging something: look again once they let go.
        if (!(error instanceof PptxCommandAdmissionError) || error.code !== 'gesture-active') {
          console.error('[slides] review failed:', error);
          return;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 300);
        });
      }
    }
  }, [runSync, serial]);

  useEffect(() => {
    void sync();
  }, [proposals, sync]);

  const show = useCallback(
    async (id?: string) => {
      if (!api) return;
      const sessionId = id ? sessionIds.get(id) : undefined;
      if (!sessionId) {
        if (api.commands.getState('proposalDiff').value) {
          await api.commands.execute('proposalDiff', { enabled: false });
        }
        return;
      }
      const slide = id ? changes[id]?.[0]?.slide : undefined;
      if (slide) await api.goToSlideAsync(slide);
      await api.commands.execute('proposalSelect', { proposalId: sessionId });
      await api.commands.execute('proposalDiff', { enabled: true });
      if (slide === null) await openSuggestedSlide(rootRef.current);
    },
    [api, changes, rootRef],
  );

  const select = useCallback(
    async (id?: string) => {
      setSelectedId(id);
      await serial(() => show(id));
    },
    [serial, show],
  );

  const accept = useCallback(
    async (ids: string[]) => {
      if (!api) return;
      setBusy(true);
      try {
        const accepted = await serial(async () => {
          await show();
          const applied: string[] = [];
          for (const id of ids) {
            // An earlier one, or the user, may have changed the same content.
            await runSync();
            const sessionId = sessionIds.get(id);
            if (!sessionId) continue;
            const result = await api.commands.execute('proposalAccept', { proposalId: sessionId });
            if (!result.ok) {
              console.error('[slides] accept refused:', result.failure);
              continue;
            }
            sessionIds.delete(id);
            applied.push(id);
            latest.current = latest.current.filter((proposal) => proposal.id !== id);
          }
          if (applied.length > 0) saver.queue(await api.save(), applied);
          return applied;
        });
        setSelectedId(undefined);
        if (accepted.length === 0) {
          toast.error(t('review.failed'));
          await sync();
          return;
        }
        setDecided((previous) => [...previous, ...accepted]);
        await saver.flush();
      } catch (error) {
        console.error('[slides] accept failed:', error);
        toast.error(t('review.failed'));
      } finally {
        setBusy(false);
      }
    },
    [api, runSync, saver, serial, show, sync, t],
  );

  const reject = useCallback(
    async (id: string) => {
      setBusy(true);
      setSelectedId((current) => (current === id ? undefined : current));
      setDecided((previous) => [...previous, id]);
      try {
        await serial(() => show());
        onDeckChange(await slidesService.rejectProposals(saver.fileId, [id]));
      } catch (error) {
        console.error('[slides] reject failed:', error);
        setDecided((previous) => previous.filter((item) => item !== id));
        toast.error(t('review.failed'));
      } finally {
        setBusy(false);
      }
    },
    [onDeckChange, saver, serial, show, t],
  );

  return { accept, busy, changes, proposals, reject, select, selectedId, states, sync };
};
