import { ProgressiveBlur } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { sx } from '@/styles/sx';

import { getMarqueeDuration, shouldRevealOnPointerDown } from './utils';

const scrollToHead = stylex.keyframes({
  '0%, 20%': { transform: 'translateX(0)' },
  '40%, 60%': { transform: 'translateX(var(--tail-marquee-offset))' },
  '80%, 100%': { transform: 'translateX(0)' },
});

// Opacity of a blur edge over one loop, in step with `scrollToHead`'s holds
// (0–20% rest, 40–60% far end, 80–100% rest). The edge on the side the text
// scrolls toward is hidden at rest and shows while away from it...
const edgeAwayFromRest = stylex.keyframes({
  '0%, 20%': { opacity: 0 },
  '25%, 75%': { opacity: 1 },
  '80%, 100%': { opacity: 0 },
});

// ...and the other edge shows at rest and clears while the far end is held.
const edgeAtRest = stylex.keyframes({
  '0%, 35%': { opacity: 1 },
  '40%, 60%': { opacity: 0 },
  '65%, 100%': { opacity: 1 },
});

/** Width of a blur edge; wide enough for ~2 monospace characters at 12px. */
export const BLUR_EDGE_WIDTH = 20;

const styles = stylex.create({
  container: {
    // Paths read left to right in every locale; the alignment, fade and
    // translate below all assume LTR, so pin it even inside an RTL page.
    direction: 'ltr',
    unicodeBidi: 'isolate',
    overflow: 'hidden',
    display: 'flex',
    flex: '1',
    justifyContent: 'flex-end',
    minWidth: 0,
  },
  head: {
    justifyContent: 'flex-start',
  },
  blurContainer: {
    position: 'relative',
  },
  content: {
    flex: 'none',
    whiteSpace: 'nowrap',
  },
  edge: {
    pointerEvents: 'none',
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: `${BLUR_EDGE_WIDTH}px`,
  },
  edgeLeft: { left: 0 },
  edgeRight: { right: 0 },
  edgeHidden: { opacity: 0 },
  edgeShown: { opacity: 1 },
  overflowingHead: {
    maskImage: {
      'default': 'linear-gradient(to left, transparent, #000 16px)',
      ':is(:focus-visible > *, :focus-visible > * > *)': 'none',
      ':is([data-revealing])': 'none',
      '@media (hover: hover)': { 'default': null, ':hover': 'none' },
    },
  },
  overflowing: {
    maskImage: {
      'default': 'linear-gradient(to right, transparent, #000 16px)',
      ':is(:focus-visible > *, :focus-visible > * > *)': 'none',
      ':is([data-revealing])': 'none',
      '@media (hover: hover)': { 'default': null, ':hover': 'none' },
    },
  },
  animated: {
    animationName: {
      'default': null,
      ':is(:focus-visible > * > span, :focus-visible > * > * > span)': scrollToHead,
      ':is([data-revealing] > span)': scrollToHead,
      '@media (hover: hover)': {
        'default': null,
        ':is(:hover > span)': scrollToHead,
        '@media (prefers-reduced-motion: reduce)': {
          'default': 'none',
          ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'none',
          ':is([data-revealing] > span)': 'none',
          ':is(:hover > span)': 'none',
        },
      },
      '@media (prefers-reduced-motion: reduce)': {
        'default': 'none',
        ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'none',
        ':is([data-revealing] > span)': 'none',
        ':is(:hover > span)': 'none',
      },
    },
    animationDuration: {
      'default': null,
      ':is(:focus-visible > * > span, :focus-visible > * > * > span)':
        'var(--tail-marquee-duration)',
      ':is([data-revealing] > span)': 'var(--tail-marquee-duration)',
      '@media (hover: hover)': {
        'default': null,
        ':is(:hover > span)': 'var(--tail-marquee-duration)',
        '@media (prefers-reduced-motion: reduce)': {
          'default': '0s',
          ':is(:focus-visible > * > span, :focus-visible > * > * > span)': '0s',
          ':is([data-revealing] > span)': '0s',
          ':is(:hover > span)': '0s',
        },
      },
      '@media (prefers-reduced-motion: reduce)': {
        'default': '0s',
        ':is(:focus-visible > * > span, :focus-visible > * > * > span)': '0s',
        ':is([data-revealing] > span)': '0s',
        ':is(:hover > span)': '0s',
      },
    },
    animationTimingFunction: {
      'default': null,
      ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'ease-in-out',
      ':is([data-revealing] > span)': 'ease-in-out',
      '@media (hover: hover)': {
        'default': null,
        ':is(:hover > span)': 'ease-in-out',
        '@media (prefers-reduced-motion: reduce)': {
          'default': 'ease',
          ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'ease',
          ':is([data-revealing] > span)': 'ease',
          ':is(:hover > span)': 'ease',
        },
      },
      '@media (prefers-reduced-motion: reduce)': {
        'default': 'ease',
        ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'ease',
        ':is([data-revealing] > span)': 'ease',
        ':is(:hover > span)': 'ease',
      },
    },
    animationIterationCount: {
      'default': null,
      ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'infinite',
      ':is([data-revealing] > span)': 1,
      '@media (hover: hover)': {
        'default': null,
        ':is(:hover > span)': 'infinite',
        '@media (prefers-reduced-motion: reduce)': {
          'default': 1,
          ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 1,
          ':is([data-revealing] > span)': 1,
          ':is(:hover > span)': 1,
        },
      },
      '@media (prefers-reduced-motion: reduce)': {
        'default': 1,
        ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 1,
        ':is([data-revealing] > span)': 1,
        ':is(:hover > span)': 1,
      },
    },
  },
  // Same triggers, durations and reduced-motion fallbacks as `animated`; only
  // the keyframes differ, so an edge fades exactly while the text moves.
  edgeAwayAnimated: {
    animationName: {
      'default': null,
      ':is(:focus-visible > * > span, :focus-visible > * > * > span)': edgeAwayFromRest,
      ':is([data-revealing] > span)': edgeAwayFromRest,
      '@media (hover: hover)': {
        'default': null,
        ':is(:hover > span)': edgeAwayFromRest,
        '@media (prefers-reduced-motion: reduce)': {
          'default': 'none',
          ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'none',
          ':is([data-revealing] > span)': 'none',
          ':is(:hover > span)': 'none',
        },
      },
      '@media (prefers-reduced-motion: reduce)': {
        'default': 'none',
        ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'none',
        ':is([data-revealing] > span)': 'none',
        ':is(:hover > span)': 'none',
      },
    },
  },
  edgeRestAnimated: {
    animationName: {
      'default': null,
      ':is(:focus-visible > * > span, :focus-visible > * > * > span)': edgeAtRest,
      ':is([data-revealing] > span)': edgeAtRest,
      '@media (hover: hover)': {
        'default': null,
        ':is(:hover > span)': edgeAtRest,
        '@media (prefers-reduced-motion: reduce)': {
          'default': 'none',
          ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'none',
          ':is([data-revealing] > span)': 'none',
          ':is(:hover > span)': 'none',
        },
      },
      '@media (prefers-reduced-motion: reduce)': {
        'default': 'none',
        ':is(:focus-visible > * > span, :focus-visible > * > * > span)': 'none',
        ':is([data-revealing] > span)': 'none',
        ':is(:hover > span)': 'none',
      },
    },
  },
});

interface TailMarqueeProps {
  /**
   * Which end shows at rest. `tail` suits paths, which read from the end;
   * `head` suits names and hostnames, which read from the start.
   * @default 'tail'
   */
  anchor?: 'head' | 'tail';
  children: ReactNode;
  className?: string;
  /**
   * How the cut-off ends are softened. `mask` fades the hidden side and drops
   * the fade while scrolling; `blur` lays a progressive blur on each end that
   * has hidden text, following the scroll, and suits a solid background.
   * @default 'mask'
   */
  edge?: 'blur' | 'mask';
  /**
   * Background the `blur` edges fade into; match the surface behind the text.
   * @default cssVar.colorBgContainer
   */
  edgeColor?: string;
  style?: CSSProperties;
}

interface BlurEdgeProps {
  /** Hidden at rest, shown while the text is away from its resting end. */
  awayFromRest: boolean;
  color: string;
  side: 'left' | 'right';
}

const BlurEdge = ({ awayFromRest, color, side }: BlurEdgeProps) => (
  <span
    aria-hidden
    data-edge={side}
    {...stylex.props(
      styles.edge,
      side === 'left' ? styles.edgeLeft : styles.edgeRight,
      styles.animated,
      awayFromRest ? styles.edgeHidden : styles.edgeShown,
      awayFromRest ? styles.edgeAwayAnimated : styles.edgeRestAnimated,
    )}
  >
    <ProgressiveBlur
      color={color}
      gradientOpacity={1}
      height={BLUR_EDGE_WIDTH}
      layers={3}
      maxBlur={3}
      position={side}
    />
  </span>
);

/**
 * Single-line text that keeps one end visible when it overflows — the tail by
 * default (paths read from the end), or the head — and scrolls to the other
 * end and back on hover, on keyboard focus of the enclosing control, or once
 * per tap on touch screens. The full text is also exposed as a native tooltip.
 */
const TailMarquee = ({
  anchor = 'tail',
  children,
  className,
  edge = 'mask',
  edgeColor = cssVar.colorBgContainer,
  style,
}: TailMarqueeProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  const [fullText, setFullText] = useState<string>();
  const [revealing, setRevealing] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const content = contentRef.current;
    if (!container || !content) return;

    const measure = () => {
      setOverflow(Math.max(0, content.offsetWidth - container.clientWidth));
      setFullText(content.textContent ?? undefined);
    };
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const handlePointerDown = (event: PointerEvent) => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (shouldRevealOnPointerDown({ overflow, pointerType: event.pointerType, reducedMotion }))
      setRevealing(true);
  };

  const duration = getMarqueeDuration(overflow);
  const isOverflowing = overflow > 0;
  const isHead = anchor === 'head';
  const isBlur = edge === 'blur';

  return (
    <div
      data-revealing={revealing || undefined}
      ref={containerRef}
      title={isOverflowing ? fullText : undefined}
      {...sx(
        styles.container,
        isHead && styles.head,
        isBlur && styles.blurContainer,
        isOverflowing && !isBlur && (isHead ? styles.overflowingHead : styles.overflowing),
        className,
        {
          ...style,
          '--tail-marquee-duration': `${duration}s`,
          // Head-anchored text starts flush left and scrolls left to its tail.
          '--tail-marquee-offset': `${isHead ? -overflow : overflow}px`,
        } as CSSProperties,
      )}
      onAnimationEnd={() => setRevealing(false)}
      onPointerDown={handlePointerDown}
    >
      <span ref={contentRef} {...stylex.props(styles.content, isOverflowing && styles.animated)}>
        {children}
      </span>
      {isOverflowing && isBlur && (
        <>
          <BlurEdge awayFromRest={isHead} color={edgeColor} side={'left'} />
          <BlurEdge awayFromRest={!isHead} color={edgeColor} side={'right'} />
        </>
      )}
    </div>
  );
};

export default TailMarquee;
