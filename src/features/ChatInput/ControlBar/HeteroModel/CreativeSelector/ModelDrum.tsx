'use client';

import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LockIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import { sx } from '@/styles/sx';

import { routedTextStyles } from '../../../components/routedText';
import type { SelectorDimensionOption } from '../selectorView';
import type { DrumMotion } from './drum';
import {
  clampVelocity,
  flingTarget,
  nearestEnabled,
  rubberBand,
  stepSpring,
  wheelTarget,
} from './drum';

const ITEM_HEIGHT = 32;
/** Degrees between neighbouring names on the drum. */
const ITEM_STEP = 22;
const ITEM_RADIUS = ITEM_HEIGHT / 2 / Math.tan(((ITEM_STEP / 2) * Math.PI) / 180);
/** A drag of one row turns the drum by one name, so the names stay under the finger. */
const DRAG_PX = ITEM_HEIGHT;
/** Pointer travel below which a press is a click on a name, not a drag. */
const CLICK_SLOP = 4;
/** Trackpad travel that turns the drum by one name: a row, like a drag. */
const WHEEL_PX = ITEM_HEIGHT;
/** Quiet time after the last wheel event before the drum settles on a name. */
const WHEEL_IDLE_MS = 140;
/** Keyboard steps write once the key presses pause. */
const KEY_COMMIT_MS = 250;
/** A pick the host has not echoed back by then is treated as lost. */
const PENDING_TIMEOUT_MS = 4000;
/** A pointer held still this long before release carries no fling. */
const FLING_STALE_MS = 80;

const styles = stylex.create({
  // Dragging the drum must not select the model names.
  drum: {
    userSelect: 'none',
    position: 'relative',
    overflow: 'hidden',
    flex: 'none',
    width: '168px',
    height: '184px',
    borderRadius: '12px',
    cursor: 'ns-resize',
    touchAction: 'none',
    perspective: '520px',
    maskImage: 'linear-gradient(transparent, #000 22%, #000 78%, transparent)',
    outline: 'none',
  },
  window: {
    position: 'absolute',
    insetInline: '4px',
    insetBlockStart: '50%',
    height: `${ITEM_HEIGHT}px`,
    marginBlockStart: `${-ITEM_HEIGHT / 2}px`,
    borderRadius: '8px',
    backgroundColor: cssVar.colorFillSecondary,
  },
  // Turned every frame from script; a CSS transition would lag behind the pointer.
  wheel: { position: 'absolute', inset: 0, transformStyle: 'preserve-3d' },
  item: {
    position: 'absolute',
    insetInline: 0,
    insetBlockStart: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: `${ITEM_HEIGHT}px`,
    marginBlockStart: `${-ITEM_HEIGHT / 2}px`,
    paddingInline: '8px',
    overflow: 'hidden',
    fontSize: '14px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    backfaceVisibility: 'hidden',
    transition: 'color 0.15s',
  },
  current: { fontWeight: 600, color: cssVar.colorText },
  disabled: { color: cssVar.colorTextQuaternary },
  locked: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    justifyContent: 'center',
    width: '168px',
    fontSize: '14px',
    color: cssVar.colorTextTertiary,
    cursor: 'not-allowed',
  },
});

interface ModelDrumProps {
  ariaLabel: string;
  current: string;
  /** Why the model cannot change here; the drum then shows the model, locked. */
  locked?: string;
  onPick: (value: string) => void;
  options: SelectorDimensionOption[];
}

type Mode = 'drag' | 'idle' | 'settle' | 'wheel';

interface Drag {
  lastRaw: number;
  lastT: number;
  moved: boolean;
  /** Index of the name pressed, for a click; pointer capture hides it by release. */
  pressed?: number;
  startPos: number;
  startY: number;
}

/**
 * Models on a turning drum: drag, fling, scroll or use the arrow keys; click a
 * name to pick it. The drum moves locally and writes one pick once it comes to
 * rest, so it never waits on, or jumps back to, a write still in flight.
 */
const ModelDrum = memo<ModelDrumProps>(({ ariaLabel, current, locked, onPick, options }) => {
  const drumId = useId();
  const selected = Math.max(
    0,
    options.findIndex((option) => option.value === current),
  );

  const motion = useRef<DrumMotion & { mode: Mode; wheelFrom: number }>({
    mode: 'idle',
    pos: selected,
    target: selected,
    vel: 0,
    wheelFrom: selected,
  });
  const drag = useRef<Drag>(undefined);
  const wheelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const frame = useRef(0);
  const lastFrame = useRef(0);
  const wheelTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const commitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<{ at: number; value: string }>(undefined);
  const [nearest, setNearest] = useState(selected);
  const nearestRef = useRef(selected);

  // Handlers run from timers and frames; they read the latest props from here.
  const latest = useRef({ current, onPick, options });
  latest.current = { current, onPick, options };

  const last = options.length - 1;

  const paint = () => {
    const { pos } = motion.current;
    if (wheelRef.current) wheelRef.current.style.transform = `rotateX(${pos * ITEM_STEP}deg)`;
    itemRefs.current.forEach((item, i) => {
      if (item) item.style.opacity = String(Math.max(0, 1 - Math.abs(i - pos) * 0.24));
    });
    const index = Math.min(latest.current.options.length - 1, Math.max(0, Math.round(pos)));
    if (index !== nearestRef.current) {
      nearestRef.current = index;
      setNearest(index);
    }
  };

  const tick = (now: number) => {
    const seconds = Math.min(0.05, (now - lastFrame.current) / 1000);
    lastFrame.current = now;
    const rested = stepSpring(motion.current, seconds);
    paint();
    if (rested && motion.current.mode === 'settle') {
      motion.current.mode = 'idle';
      frame.current = 0;
      return;
    }
    frame.current = requestAnimationFrame(tick);
  };

  const run = () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      motion.current.pos = motion.current.target;
      motion.current.vel = 0;
      paint();
      return;
    }
    if (frame.current) return;
    lastFrame.current = performance.now();
    frame.current = requestAnimationFrame(tick);
  };

  const stop = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  };

  const settleOn = (index: number, commitDelay = 0) => {
    motion.current.target = index;
    motion.current.mode = 'settle';
    run();
    clearTimeout(commitTimer.current);
    const write = () => {
      const option = latest.current.options[index];
      if (!option || option.disabled || option.value === latest.current.current) return;
      pending.current = { at: Date.now(), value: option.value };
      latest.current.onPick(option.value);
    };
    if (commitDelay) commitTimer.current = setTimeout(write, commitDelay);
    else write();
  };

  /**
   * End a drag however it ends: a release anywhere on the page, a cancel, a lost
   * capture, or a move with no button held. `abort` settles without a click or
   * fling. Kept in a ref so the page-level listeners always run the latest one.
   */
  const endDrag = useRef<(timeStamp: number, abort?: boolean) => void>(() => {});
  endDrag.current = (timeStamp, abort = false) => {
    const d = drag.current;
    drag.current = undefined;
    if (!d) return;
    const m = motion.current;
    const list = latest.current.options;
    if (!d.moved) {
      const index = abort ? Math.round(m.pos) : (d.pressed ?? Math.round(m.pos));
      settleOn(list[index]?.disabled ? Math.round(m.pos) : index);
      return;
    }
    if (abort || timeStamp - d.lastT > FLING_STALE_MS) m.vel = 0;
    settleOn(flingTarget(list, m.pos, m.vel));
  };

  // A release outside the drum still ends the drag, even if capture failed.
  useEffect(() => {
    const onUp = (event: PointerEvent) => endDrag.current(event.timeStamp);
    const onCancel = (event: PointerEvent) => endDrag.current(event.timeStamp, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    return () => {
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
    };
  }, []);

  // Names added or reordered by a render start at the drum's current angle.
  useLayoutEffect(paint);

  useEffect(
    () => () => {
      stop();
      clearTimeout(wheelTimer.current);
      clearTimeout(commitTimer.current);
    },
    [],
  );

  // Follow a value changed elsewhere, but not the echo of a pick still in flight.
  useEffect(() => {
    if (pending.current) {
      const echoed = pending.current.value === current;
      if (!echoed && Date.now() - pending.current.at < PENDING_TIMEOUT_MS) return;
      pending.current = undefined;
      if (echoed) return;
    }
    const m = motion.current;
    if (m.mode === 'drag' || m.mode === 'wheel' || m.target === selected) return;
    m.target = selected;
    m.mode = 'settle';
    run();
    // `run` reads only refs; re-running on its identity would fight a turning drum.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, selected]);

  if (locked)
    return (
      <Tooltip title={locked}>
        <div {...stylex.props(styles.locked)}>
          <Icon icon={LockIcon} />
          {options[selected]?.label}
        </div>
      </Tooltip>
    );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    // The host popover would otherwise take the arrows.
    event.preventDefault();
    event.stopPropagation();
    const dir = event.key === 'ArrowDown' ? 1 : -1;
    const from = Math.round(motion.current.target);
    const next = nearestEnabled(options, Math.min(last, Math.max(0, from + dir)), dir);
    if (next !== from) settleOn(next, KEY_COMMIT_MS);
  };

  return (
    <div
      aria-activedescendant={`${drumId}-${nearest}`}
      aria-label={ariaLabel}
      role={'listbox'}
      tabIndex={0}
      {...stylex.props(styles.drum)}
      onKeyDown={onKeyDown}
      onLostPointerCapture={(event) => endDrag.current(event.timeStamp, true)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        // Catch a drum still turning, where it is.
        stop();
        clearTimeout(wheelTimer.current);
        const m = motion.current;
        m.mode = 'drag';
        m.vel = 0;
        const pressed = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')?.dataset
          .index;
        drag.current = {
          lastRaw: m.pos,
          lastT: event.timeStamp,
          moved: false,
          pressed: pressed === undefined ? undefined : Number(pressed),
          startPos: m.pos,
          startY: event.clientY,
        };
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d) return;
        // The button came up where no release reached us: end the drag, never resume it.
        if (event.buttons === 0) return endDrag.current(event.timeStamp, true);
        const dy = event.clientY - d.startY;
        if (!d.moved && Math.abs(dy) < CLICK_SLOP) return;
        d.moved = true;
        const raw = d.startPos - dy / DRAG_PX;
        const dt = (event.timeStamp - d.lastT) / 1000;
        const m = motion.current;
        if (dt > 0) m.vel = clampVelocity(m.vel * 0.4 + ((raw - d.lastRaw) / dt) * 0.6);
        d.lastRaw = raw;
        d.lastT = event.timeStamp;
        m.pos = rubberBand(raw, last);
        m.target = m.pos;
        paint();
      }}
      onWheel={(event) => {
        const m = motion.current;
        if (m.mode === 'drag') return;
        if (m.mode !== 'wheel') {
          m.mode = 'wheel';
          m.wheelFrom = Math.round(m.target);
          clearTimeout(commitTimer.current);
        }
        // A mouse notch springs one name on; a trackpad moves the drum with the
        // fingers. Neither passes the ends: momentum scrolling keeps sending
        // deltas there, and an overshoot would hang off the window until it stops.
        const notch = event.deltaMode !== 0 || Math.abs(event.deltaY) >= 50;
        if (notch) {
          m.target = Math.min(last, Math.max(0, Math.round(m.target) + Math.sign(event.deltaY)));
          run();
        } else {
          stop();
          m.target = Math.min(last, Math.max(0, m.pos + event.deltaY / WHEEL_PX));
          m.pos = m.target;
          m.vel = 0;
          paint();
        }
        clearTimeout(wheelTimer.current);
        wheelTimer.current = setTimeout(
          () => settleOn(wheelTarget(latest.current.options, m.wheelFrom, m.target)),
          WHEEL_IDLE_MS,
        );
      }}
    >
      <div {...stylex.props(styles.window)} />
      <div ref={wheelRef} {...stylex.props(styles.wheel)}>
        {options.map((option, i) => (
          <div
            aria-disabled={option.disabled}
            aria-selected={i === nearest}
            data-index={i}
            id={`${drumId}-${i}`}
            key={option.value}
            role={'option'}
            title={option.desc}
            ref={(item) => {
              itemRefs.current[i] = item;
            }}
            {...sx(
              styles.item,
              i === nearest && styles.current,
              option.disabled && styles.disabled,
              option.routed && routedTextStyles.routed,
              { transform: `rotateX(${-i * ITEM_STEP}deg) translateZ(${ITEM_RADIUS}px)` },
            )}
          >
            {option.label}
          </div>
        ))}
      </div>
    </div>
  );
});

ModelDrum.displayName = 'ModelDrum';

export default ModelDrum;
