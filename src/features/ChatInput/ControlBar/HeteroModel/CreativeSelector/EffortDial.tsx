'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type {
  KeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  WheelEvent,
} from 'react';
import { memo, useEffect, useId, useRef, useState } from 'react';

import { useIsDark } from '@/hooks/useIsDark';
import { sx } from '@/styles/sx';

import { ROUTED_STOPS, routedTextStyles } from '../../../components/routedText';
import type { SelectorDimensionOption } from '../selectorView';
import type { ArcRenderer, ArcScene } from './arcRenderer';
import { createArcRenderer } from './arcRenderer';
import {
  DIAL_END_DEG,
  DIAL_START_DEG,
  EFFORT_TIER,
  pointerAngle,
  REDLINE_LEVELS,
  stopAtAngle,
  stopFraction,
} from './dial';
import type { KnobScene } from './knobScene';
import { loadKnobScene } from './loadKnobScene';

/* Dial geometry in CSS px. */
const WIDTH = 256;
const HEIGHT = 212;
const CX = 128;
const CY = 116;
const RADIUS = 90;
const TRACK = 16;
const KNOB = 128;

/** Pointer colour on the knob cap, per tier; amber while a faster speed is on. */
const KNOB_ACCENT = [0x9a9aa0, 0x4f6bff, 0x8b5cf6, 0xe03ad0];
const KNOB_ACCENT_FAST = 0xffb224;
/** The special levels' own pointer colours, matching their arc scenes. */
const KNOB_ACCENT_SCENE = { persistent: 0xffce40, ultra: 0xff5a78 } as const;

const rad = Math.PI / 180;
const pointAt = (deg: number, r: number) =>
  [CX + r * Math.sin(deg * rad), CY - r * Math.cos(deg * rad)] as const;
const arcPath = (from: number, to: number, r: number) => {
  const [x0, y0] = pointAt(from, r);
  const [x1, y1] = pointAt(to, r);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};

const styles = stylex.create({
  root: {
    userSelect: 'none',
    position: 'relative',
    flex: 'none',
    width: `${WIDTH}px`,
    height: `${HEIGHT}px`,
    touchAction: 'none',
    cursor: 'pointer',
  },
  // The top label sits just above the viewBox, which SVG would otherwise clip.
  layer: { position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' },
  canvas: { width: `${WIDTH}px`, height: `${HEIGHT}px` },
  track: {
    fill: 'none',
    stroke: cssVar.colorFillSecondary,
    strokeWidth: TRACK,
    strokeLinecap: 'round',
  },
  /* Only drawn where WebGL is unavailable. */
  plainFill: { fill: 'none', stroke: cssVar.colorText, strokeWidth: TRACK, strokeLinecap: 'round' },
  redline: { fill: 'none', stroke: cssVar.colorError, strokeWidth: 3, opacity: 0.55 },
  tick: { fill: cssVar.colorTextTertiary },
  tickOn: { fill: 'rgba(255, 255, 255, 0.85)' },
  label: { fontSize: '12px', fill: cssVar.colorTextTertiary, transition: 'fill 0.2s' },
  labelCurrent: { fontWeight: 600, fill: cssVar.colorText },
  labelRed: { fill: cssVar.colorError },
  knob: {
    position: 'absolute',
    insetInlineStart: `${CX - KNOB / 2}px`,
    insetBlockStart: `${CY - KNOB / 2 - 12}px`,
    width: `${KNOB}px`,
    height: `${KNOB}px`,
    borderRadius: '999px',
    cursor: { 'default': 'grab', ':active': 'grabbing' },
    outline: 'none',
  },
  readout: {
    position: 'absolute',
    insetInline: 0,
    insetBlockEnd: '20px',
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '16px',
    fontWeight: 600,
    color: cssVar.colorText,
    pointerEvents: 'none',
  },
  accessory: { display: 'inline-flex', pointerEvents: 'auto' },
});

interface EffortDialProps {
  /** Sits beside the level readout (the speed spark). */
  accessory?: ReactNode;
  ariaLabel: string;
  current: string;
  /** 0 normal, 1 fast, 2 ultrafast. */
  fast: number;
  onPick: (value: string) => void;
  /** Reasoning options, Default first. */
  options: SelectorDimensionOption[];
}

/** Trackpad travel that turns the dial by one stop. */
const WHEEL_PX = 40;
/** Quiet time after the last wheel event before the dial writes its stop. */
const WHEEL_IDLE_MS = 160;
/** A pick the host has not echoed back by then is treated as lost. */
const PENDING_TIMEOUT_MS = 4000;

/** Reasoning effort as a knob on a 270° dial; the fill is painted in WebGL. */
const EffortDial = memo<EffortDialProps>(
  ({ accessory, ariaLabel, current, fast, onPick, options }) => {
    const isDark = useIsDark();
    const arcCanvasRef = useRef<HTMLCanvasElement>(null);
    const knobCanvasRef = useRef<HTMLCanvasElement>(null);
    const arcRef = useRef<ArcRenderer | undefined>(undefined);
    const knobRef = useRef<KnobScene | undefined>(undefined);
    const [webgl, setWebgl] = useState(true);
    // While dragging or scrolling, the dial previews locally and commits once at the end.
    const [dragIndex, setDragIndex] = useState<number>();
    // A committed pick the host has not echoed back yet; shown instead of the old value.
    const [pending, setPending] = useState<string>();
    const dragging = useRef(false);
    const wheel = useRef<{ carry: number; timer?: ReturnType<typeof setTimeout> }>({ carry: 0 });

    const count = options.length;
    const committed = Math.max(
      0,
      options.findIndex((option) => option.value === current),
    );
    const pendingIndex = pending === undefined ? -1 : options.findIndex((o) => o.value === pending);
    const index = dragIndex ?? (pendingIndex >= 0 ? pendingIndex : committed);
    const shownIndex = useRef(index);
    shownIndex.current = index;
    const shown = options[index];
    // useId's punctuation is not safe inside url(#…).
    const routedId = `${useId().replaceAll(/[^\w-]/g, '')}-routed`;
    const fraction = stopFraction(index, count);
    const angle = DIAL_START_DEG + (DIAL_END_DEG - DIAL_START_DEG) * fraction;
    const tier = EFFORT_TIER[shown?.value ?? ''] ?? 0;
    const step = (DIAL_END_DEG - DIAL_START_DEG) / Math.max(1, count - 1);
    const redFrom = options.findIndex((option) => REDLINE_LEVELS[option.value]);
    const scene: ArcScene =
      shown?.value === 'ultra' || shown?.value === 'persistent' ? shown.value : 'none';
    const accent =
      fast > 0 ? KNOB_ACCENT_FAST : scene === 'none' ? KNOB_ACCENT[tier] : KNOB_ACCENT_SCENE[scene];
    const arcState = { dark: isDark, fast, fill: fraction, scene, tier };
    // What the long-lived renderers start from; they are not rebuilt when these change.
    const latest = useRef({ accent, angle, arcState });
    latest.current = { accent, angle, arcState };

    useEffect(() => {
      const canvas = arcCanvasRef.current;
      if (!canvas) return;
      const renderer = createArcRenderer(
        canvas,
        {
          centerX: CX,
          centerY: CY,
          endDeg: DIAL_END_DEG,
          radius: RADIUS,
          startDeg: DIAL_START_DEG,
          width: TRACK,
        },
        latest.current.arcState,
      );
      if (!renderer) setWebgl(false);
      arcRef.current = renderer;
      return () => {
        renderer?.dispose();
        arcRef.current = undefined;
      };
    }, []);

    useEffect(() => {
      arcRef.current?.update({ dark: isDark, fast, fill: fraction, scene, tier });
    }, [isDark, fast, fraction, scene, tier]);

    // The knob's materials follow the theme, so a theme switch builds a new one.
    useEffect(() => {
      let cancelled = false;
      let scene: KnobScene | undefined;
      void loadKnobScene().then(({ createKnobScene }) => {
        const canvas = knobCanvasRef.current;
        if (cancelled || !canvas) return;
        scene = createKnobScene(canvas, { angle: latest.current.angle, dark: isDark, size: KNOB });
        scene.setAccent(latest.current.accent);
        knobRef.current = scene;
      });
      return () => {
        cancelled = true;
        scene?.dispose();
        knobRef.current = undefined;
      };
    }, [isDark]);

    useEffect(() => {
      knobRef.current?.setAngle(angle);
      knobRef.current?.setAccent(accent);
    }, [accent, angle]);

    const indexAt = (event: ReactPointerEvent) => {
      const box = event.currentTarget.getBoundingClientRect();
      return stopAtAngle(
        pointerAngle(event.clientX - box.left - CX, event.clientY - box.top - CY),
        count,
      );
    };

    // The echo (or a write that never lands) ends the pending preview.
    useEffect(() => {
      if (pending === undefined) return;
      if (pending === current) return setPending(undefined);
      const timer = setTimeout(() => setPending(undefined), PENDING_TIMEOUT_MS);
      return () => clearTimeout(timer);
    }, [current, pending]);

    useEffect(() => () => clearTimeout(wheel.current.timer), []);

    const commit = (next: number) => {
      const option = options[next];
      if (!option || option.disabled || option.value === current) return setPending(undefined);
      setPending(option.value);
      onPick(option.value);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const delta = { ArrowDown: -1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
      const next =
        event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : delta && index + delta;
      if (next === undefined) return;
      // The host menu would otherwise take the arrows for item navigation.
      event.preventDefault();
      event.stopPropagation();
      commit(Math.min(count - 1, Math.max(0, next)));
    };

    // A mouse notch turns one stop; a trackpad turns one stop per WHEEL_PX of travel.
    // Either previews locally and writes once the scrolling pauses.
    const onWheel = (event: WheelEvent) => {
      if (dragging.current) return;
      const state = wheel.current;
      let steps: number;
      if (event.deltaMode !== 0 || Math.abs(event.deltaY) >= 50) {
        steps = event.deltaY < 0 ? 1 : -1;
      } else {
        state.carry -= event.deltaY;
        steps = Math.trunc(state.carry / WHEEL_PX);
        state.carry -= steps * WHEEL_PX;
      }
      if (steps) setDragIndex(Math.min(count - 1, Math.max(0, shownIndex.current + steps)));
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        state.carry = 0;
        commit(shownIndex.current);
        setDragIndex(undefined);
      }, WHEEL_IDLE_MS);
    };

    return (
      <div
        {...stylex.props(styles.root)}
        onWheel={onWheel}
        onLostPointerCapture={() => {
          // Capture gone without a release here: stop following, keep the committed stop.
          if (!dragging.current) return;
          dragging.current = false;
          setDragIndex(undefined);
        }}
        onPointerCancel={() => {
          dragging.current = false;
          setDragIndex(undefined);
        }}
        onPointerDown={(event) => {
          // The spark and any other control on the dial handle their own clicks;
          // capturing the pointer here would swallow them and turn the dial instead.
          if (event.button !== 0 || (event.target as Element).closest('button')) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          dragging.current = true;
          clearTimeout(wheel.current.timer);
          setDragIndex(indexAt(event));
        }}
        onPointerMove={(event) => {
          if (!dragging.current) return;
          if (event.buttons === 0) {
            dragging.current = false;
            return setDragIndex(undefined);
          }
          setDragIndex(indexAt(event));
        }}
        onPointerUp={(event) => {
          if (!dragging.current) return;
          dragging.current = false;
          commit(indexAt(event));
          setDragIndex(undefined);
        }}
      >
        <svg aria-hidden viewBox={`0 0 ${WIDTH} ${HEIGHT}`} {...stylex.props(styles.layer)}>
          {redFrom > 0 && (
            <path
              d={arcPath(
                DIAL_START_DEG + step * (redFrom - 0.5),
                DIAL_END_DEG + 4,
                RADIUS + TRACK / 2 + 5,
              )}
              {...stylex.props(styles.redline)}
            />
          )}
          <path d={arcPath(DIAL_START_DEG, DIAL_END_DEG, RADIUS)} {...stylex.props(styles.track)} />
          {!webgl && index > 0 && (
            <path d={arcPath(DIAL_START_DEG, angle, RADIUS)} {...stylex.props(styles.plainFill)} />
          )}
        </svg>
        <canvas aria-hidden ref={arcCanvasRef} {...stylex.props(styles.layer, styles.canvas)} />
        <svg aria-hidden viewBox={`0 0 ${WIDTH} ${HEIGHT}`} {...stylex.props(styles.layer)}>
          {/* The routed Default stop in the same drifting film as `routedTextStyles`. */}
          <defs>
            <linearGradient id={routedId} spreadMethod={'repeat'} x2={1}>
              {ROUTED_STOPS.map((color, i) => (
                <stop key={i} offset={i / (ROUTED_STOPS.length - 1)} stopColor={color} />
              ))}
              {!matchMedia('(prefers-reduced-motion: reduce)').matches && (
                <animateTransform
                  attributeName={'gradientTransform'}
                  dur={'6s'}
                  from={'0 0'}
                  repeatCount={'indefinite'}
                  to={'1 0'}
                  type={'translate'}
                />
              )}
            </linearGradient>
          </defs>
          {options.map((option, i) => {
            const deg = DIAL_START_DEG + step * i;
            const [tx, ty] = pointAt(deg, RADIUS);
            // Side labels grow away from the ring: centred text there runs back over the track.
            const side = Math.sin((deg * Math.PI) / 180);
            const anchor = side > 0.4 ? 'start' : side < -0.4 ? 'end' : 'middle';
            const [lx, ly] = pointAt(deg, RADIUS + TRACK / 2 + (anchor === 'middle' ? 18 : 8));
            return (
              <g key={option.value}>
                <circle
                  cx={tx}
                  cy={ty}
                  r={2.5}
                  {...stylex.props(styles.tick, index > 0 && i <= index && styles.tickOn)}
                />
                <text
                  textAnchor={anchor}
                  x={lx}
                  y={ly + 4}
                  {...sx(
                    styles.label,
                    redFrom > 0 && i >= redFrom && styles.labelRed,
                    i === index && styles.labelCurrent,
                    option.routed ? { fill: `url(#${routedId})` } : {},
                  )}
                >
                  {option.label}
                </text>
              </g>
            );
          })}
        </svg>
        <canvas
          aria-label={ariaLabel}
          aria-valuemax={count - 1}
          aria-valuemin={0}
          aria-valuenow={index}
          aria-valuetext={shown?.label}
          ref={knobCanvasRef}
          role={'slider'}
          tabIndex={0}
          onKeyDown={onKeyDown}
          {...stylex.props(styles.knob)}
        />
        <div {...stylex.props(styles.readout)}>
          <span {...stylex.props(shown?.routed && routedTextStyles.routed)}>{shown?.label}</span>
          {accessory && <span {...stylex.props(styles.accessory)}>{accessory}</span>}
        </div>
      </div>
    );
  },
);

EffortDial.displayName = 'EffortDial';

export default EffortDial;
