import {
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useSingleton } from '@/hooks/useSingleton';

import { type BoardModel, type Rect, toBounds } from '../model';
import { useArtboardStore } from '../store';
import { createPageViews } from './pageViews';
import {
  type CenteredView,
  clamp,
  formatView,
  fromCentered,
  MAX_K,
  MIN_K,
  parseView,
  toCentered,
} from './place';
import { usePlaceStorage } from './PlaceStorage';
import { useSavePlace } from './useSavePlace';

export interface ViewState {
  k: number;
  x: number;
  y: number;
}

const FLY_MS = 480;

/** What the canvas keeps in view when its size changes, until the user moves it. */
type Aim =
  | { kind: 'place'; place: CenteredView }
  | { kind: 'rect'; pad: number; rect: Rect; wholePage?: boolean };

const wholePage = (board: BoardModel): Aim => ({
  kind: 'rect',
  pad: 80,
  rect: board.bounds,
  wholePage: true,
});

const zoomAround = (v: ViewState, k: number, px: number, py: number): ViewState => ({
  k,
  x: px - ((px - v.x) / v.k) * k,
  y: py - ((py - v.y) / v.k) * k,
});

const LABEL_SPACE = 40;

const itemRect = (board: BoardModel, id: string): Rect | undefined => {
  const item = board.boardById[id];
  if (!item) return;
  const rect = toBounds(item.rect);
  return { ...rect, minY: rect.minY - LABEL_SPACE };
};

const groupBounds = (board: BoardModel, id: string | undefined): Rect | undefined => {
  const group = id ? board.groups.find((g) => g.id === id) : undefined;
  if (!group) return;
  const rect = toBounds(group.rect);
  return { ...rect, minY: rect.minY - LABEL_SPACE };
};

export const useViewport = (
  ref: RefObject<HTMLDivElement | null>,
  board: BoardModel,
  onBackgroundClick: () => void,
) => {
  const [view, setView] = useState<ViewState>({ k: 0.3, x: 40, y: 200 });
  const [flying, setFlying] = useState(false);
  const [panning, setPanning] = useState(false);
  const drag = useRef<{
    moved: boolean;
    onItem: boolean;
    pointerId: number;
    sx: number;
    sy: number;
    vx: number;
    vy: number;
  }>(null);
  const suppressClick = useRef(false);
  const storage = usePlaceStorage();
  const savedAim = (pageId: string | undefined): Aim | undefined => {
    const saved = storage?.read();
    const place = saved?.page === pageId ? parseView(saved?.view) : undefined;
    return place && { kind: 'place', place };
  };
  const firstAim = useSingleton(() => savedAim(board.pageId) ?? wholePage(board));
  const target = useRef<Aim | null>(firstAim);
  const boardRef = useRef(board);
  boardRef.current = board;
  const flyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const animate = useCallback(() => {
    setFlying(true);
    clearTimeout(flyTimer.current);
    flyTimer.current = setTimeout(() => setFlying(false), FLY_MS);
  }, []);

  const fit = useCallback(
    (aim: Aim, smooth = true) => {
      const el = ref.current;
      if (!el) return;
      target.current = aim;
      if (aim.kind === 'place') {
        setFlying(false);
        setView(fromCentered(aim.place, { height: el.clientHeight, width: el.clientWidth }));
        return;
      }
      const { pad, rect: b } = aim;
      const { mode, outlineOpen } = useArtboardStore.getState();
      const outline =
        outlineOpen && mode === 'discuss'
          ? el.parentElement?.querySelector<HTMLElement>('[data-artboard-outline]')
          : null;
      const inset = outline ? outline.offsetLeft + outline.offsetWidth + 8 : 0;
      const vw = el.clientWidth - inset;
      const vh = el.clientHeight;
      // Keep three quarters of even a narrow visible area available for the board.
      const padX = Math.min(pad, vw / 8);
      const padY = Math.min(pad, vh / 8);
      const k = clamp(
        Math.min((vw - padX * 2) / (b.maxX - b.minX), (vh - padY * 2) / (b.maxY - b.minY)),
        MIN_K,
        1,
      );
      if (smooth) animate();
      setView({
        k,
        x: inset + vw / 2 - ((b.minX + b.maxX) / 2) * k,
        y: vh / 2 - ((b.minY + b.maxY) / 2) * k,
      });
    },
    [animate, ref],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const el = ref.current;
      if (!el) return;
      target.current = null;
      animate();
      setView((v) =>
        zoomAround(v, clamp(v.k * factor, MIN_K, MAX_K), el.clientWidth / 2, el.clientHeight / 2),
      );
    },
    [animate, ref],
  );

  const fitAll = useCallback(() => fit(wholePage(boardRef.current)), [fit]);

  // Before the first paint, so a reload does not fly in from the default view.
  useLayoutEffect(() => {
    if (firstAim.kind === 'place') fit(firstAim);
  }, [firstAim, fit]);

  const pageViews = useSingleton(() => createPageViews<{ aim: Aim | null; view: ViewState }>());
  const pageRef = useRef(board.pageId);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const previous = pageRef.current;
    if (previous === board.pageId) return;
    pageRef.current = board.pageId;
    const left = { aim: target.current, view: viewRef.current };
    const saved = pageViews.swap(previous, board.pageId, left);
    if (!saved) return fit(savedAim(board.pageId) ?? wholePage(boardRef.current), false);
    target.current = saved.aim;
    setFlying(false);
    setView(saved.view);
  }, [board.pageId, fit]);

  const savePlace = useSavePlace(() => {
    const el = ref.current;
    if (drag.current || !el?.clientWidth) return undefined;
    const { pageId: page, pages } = boardRef.current;
    if (!page) return null;
    const aim = target.current;
    if (aim?.kind === 'rect' && aim.wholePage) return page === pages[0].id ? null : { page };
    const place =
      aim?.kind === 'place'
        ? aim.place
        : toCentered(viewRef.current, { height: el.clientHeight, width: el.clientWidth });
    return { page, view: formatView(place) };
  });
  useEffect(savePlace, [board.pageId, savePlace, view]);

  const outlineOpen = useArtboardStore((s) => s.outlineOpen);
  useEffect(() => {
    const t = target.current;
    if (t) fit(t);
  }, [fit, outlineOpen]);

  const camera = useArtboardStore((s) => s.camera);
  useEffect(() => {
    if (!camera) return;
    const current = boardRef.current;
    if (camera.kind === 'all') return fitAll();
    if (camera.kind === 'item') {
      const rect = itemRect(current, camera.id);
      if (rect) fit({ kind: 'rect', pad: 120, rect });
      return;
    }
    const rect = groupBounds(
      current,
      camera.kind === 'journey' ? current.journeyGroupId : camera.id,
    );
    if (rect) fit({ kind: 'rect', pad: 48, rect });
  }, [camera, fit, fitAll]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const t = target.current;
      if (t) fit(t, false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit, ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      target.current = null;
      setFlying(false);
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      if (e.ctrlKey || e.metaKey) {
        setView((v) =>
          zoomAround(v, clamp(v.k * Math.exp(-e.deltaY * 0.01), MIN_K, MAX_K), px, py),
        );
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref]);

  useEffect(() => () => clearTimeout(flyTimer.current), []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    drag.current = {
      moved: false,
      onItem: !!(e.target as HTMLElement).closest('[data-board-item]'),
      pointerId: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      vx: view.x,
      vy: view.y,
    };
    setFlying(false);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) {
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      target.current = null;
      setPanning(true);
    }
    setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d && d.pointerId !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
    if (d?.moved) suppressClick.current = true;
    if (d && !d.moved && !d.onItem) onBackgroundClick();
  };

  // Ctrl+click and a long press open a menu mid-press, and the release then lands on
  // the menu: end the drag here, or the canvas keeps following the pointer.
  const onContextMenu = () => {
    drag.current = null;
    setPanning(false);
  };

  const onClickCapture = (e: { stopPropagation: () => void }) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.stopPropagation();
  };

  return {
    fitAll,
    flying,
    handlers: {
      onClickCapture,
      onContextMenu,
      onPointerCancel: onPointerUp,
      onPointerDown,
      onPointerMove,
      onPointerUp,
    },
    panning,
    view,
    zoomBy,
  };
};
