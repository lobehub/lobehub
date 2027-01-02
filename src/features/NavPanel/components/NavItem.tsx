'use client';

import { type BlockProps, type DropdownItem, type IconProps } from '@lobehub/ui';
import {
  Block,
  Center,
  ContextMenuTrigger,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the action reveal hangs on the row's :has() (focus or an open popup anywhere inside), which StyleX can only write as a universal descendant
  createStaticStyles,
  cssVar,
  Flexbox,
  Icon,
  Spin,
  Text,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { type FocusEvent, type PointerEvent, type ReactNode } from 'react';
import { memo } from 'react';

import { sx } from '@/styles/sx';
import { isModifierClick } from '@/utils/navigation';

import { useNavItemMetrics } from '../density';
import { type LazyActions, useLazyActions } from './useLazyActions';
import {
  NAV_ITEM_ACTIONS_INSET_VAR,
  NAV_ITEM_CONTENT_FADE,
  useTitleMarquee,
  useTitleMarqueeAvailable,
} from './useTitleMarquee';

const ACTION_CLASS_NAME = 'nav-item-actions';
const CONTENT_CLASS_NAME = 'nav-item-content';
const INTERACTIVE_EXTRA_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="menuitem"]';

const isInteractiveExtraTarget = (target: EventTarget | null, container: Node): boolean => {
  if (!target || typeof (target as Node).nodeType !== 'number') return false;
  const node = target as Node;
  const element =
    typeof (node as Element).closest === 'function' ? (node as Element) : node.parentElement;
  const interactive = element?.closest(INTERACTIVE_EXTRA_SELECTOR);
  return !!interactive && container.contains(interactive);
};

const styles = stylex.create({
  container: {
    // Width the title fades out under: one small action icon (24px) plus spacing.
    // Each extra icon adds its 24px plus the 2px gap. The focus guards and the
    // aria-owns portal marker an open menu inserts beside its trigger are not
    // icons, so they are not counted. Same name as NAV_ITEM_ACTIONS_INSET_VAR,
    // which StyleX cannot read from an import.
    '--nav-item-actions-inset': {
      'default': '28px',
      ':has(.nav-item-actions > :nth-child(2 of :not([data-base-ui-focus-guard], [aria-owns])))':
        '54px',
    },
    'userSelect': 'none',
    'overflow': 'hidden',
    'minWidth': '32px',
  },
  marqueeText: {
    display: 'block',
    width: 'max-content',
  },
  /* Clipped titles fade out at the right edge instead of ending in an ellipsis,
     which spends ~3ch of row width on punctuation. The box is as wide as the
     row, so a title that fits never reaches the fade. While hovered, the
     marquee animates both edge widths (see useTitleMarquee). The custom
     properties are TITLE_MARQUEE_FADE_END_VAR / TITLE_MARQUEE_FADE_START_VAR and
     16px is TITLE_MARQUEE_FADE, written out because StyleX cannot read imports. */
  marqueeViewport: {
    '--nav-title-marquee-fade-end': '16px',
    'overflow': 'hidden',
    'display': 'block',
    'whiteSpace': 'nowrap',
    'maskImage':
      'linear-gradient(to right, transparent, black var(--nav-title-marquee-fade-start, 0px), black calc(100% - var(--nav-title-marquee-fade-end)), transparent)',
  },
});

// The reveal is keyed on the row's `:has()` (focus inside the actions, an open
// popup anywhere in the row), which StyleX can only express as a universal
// descendant after `:has()`. The actions' resting state stays beside it so
// both sides of the reveal resolve in the same stylesheet.
const fallback = createStaticStyles(({ css }) => ({
  container: css`
    /* focus-visible, not focus-within: closing a dropdown hands focus back to its
       trigger, which would pin the actions open after the pointer has left. */
    &:hover,
    &:has(.${ACTION_CLASS_NAME} :focus-visible),
    &:has([data-popup-open]) {
      .${ACTION_CLASS_NAME} {
        pointer-events: auto;
        opacity: 1;
      }

      /* Fade the covered text itself instead of painting a row-colored plate over it,
         so the overlay matches any row background (hover / active / none). */
      &:has(> .${ACTION_CLASS_NAME}) .${CONTENT_CLASS_NAME} {
        mask-image: linear-gradient(
          to right,
          black calc(100% - var(${NAV_ITEM_ACTIONS_INSET_VAR}) - ${NAV_ITEM_CONTENT_FADE}px),
          transparent calc(100% - var(${NAV_ITEM_ACTIONS_INSET_VAR}))
        );
      }
    }

    /* Overlay instead of in-flow so revealing the actions never re-truncates the title. */
    .${ACTION_CLASS_NAME} {
      pointer-events: none;

      position: absolute;
      inset-block: 0;
      inset-inline-end: 0;

      padding-inline-end: 6px;

      opacity: 0;
    }
  `,
}));

export interface NavItemSlots {
  /** Stacked under the leading icon, e.g. a short status label on a two-line row. */
  iconBelow?: ReactNode;
  iconPostfix?: ReactNode;
  titlePrefix?: ReactNode;
  /** Passive status after the title. Clicking it still selects the row. */
  titleSuffix?: ReactNode;
}

export interface NavItemProps extends Omit<BlockProps, 'children' | 'title'> {
  /**
   * Pass a thunk to defer mounting until the row is first pointed at or focused.
   * Actions are invisible until `:hover` anyway, and an overlay-bearing action (a
   * dropdown, a popover) costs a dozen fibers per row — enough to matter in a
   * list. Focus counts as well as the pointer: a keyboard user tabs to the row
   * and must still find the actions in the tab order. Once mounted it stays
   * mounted, so an open popup survives the pointer leaving the row.
   */
  actions?: LazyActions;
  active?: boolean;
  contextMenuItems?: DropdownItem[] | (() => DropdownItem[]);
  /**
   * Optional second line rendered under the title (e.g. a topic's project
   * directory). When set, the row grows to fit both lines; when omitted the
   * layout is byte-identical to a single-line row.
   */
  description?: ReactNode;
  disabled?: boolean;
  extra?: ReactNode;
  /**
   * Optional href for cmd+click to open in new tab
   */
  href?: string;
  icon?: IconProps['icon'];
  iconSize?: number;
  loading?: boolean;
  slots?: NavItemSlots;
  title: ReactNode;
  /**
   * Override the title text color. Defaults to colorText when active and
   * colorTextSecondary otherwise. Pass cssVar.colorText to keep a row's title
   * fully emphasized regardless of active state (e.g. topic titles).
   */
  titleColor?: string;
  /**
   * Reveal an overflowing title by sliding it to its tail while the row is
   * hovered, instead of showing it in a tooltip. Use for rows whose titles are
   * long free text (topic titles); at rest a clipped title fades out at its
   * right edge instead of ending in an ellipsis. Under reduced motion or an
   * RTL locale the row keeps the ellipsis and tooltip, since the slide and the
   * edge fades assume left-to-right text.
   */
  titleMarquee?: boolean;
}

const NavItem = memo<NavItemProps>(
  ({
    className,
    actions,
    contextMenuItems,
    active,
    href,
    icon,
    iconSize: iconSizeProp,
    title,
    titleColor,
    titleMarquee,
    description,
    onClick,
    disabled,
    loading,
    extra,
    slots,
    style,
    onFocus,
    onPointerEnter,
    onPointerLeave,
    ...rest
  }) => {
    const metrics = useNavItemMetrics();
    const iconSize = iconSizeProp ?? metrics.iconSize;
    const { mount: mountLazyActions, node: renderedActions } = useLazyActions(actions);
    const marqueeAvailable = useTitleMarqueeAvailable();
    const marquee = !!titleMarquee && marqueeAvailable;
    const {
      start: startTitleMarquee,
      stop: stopTitleMarquee,
      textRef: titleTextRef,
      viewportRef: titleViewportRef,
    } = useTitleMarquee(marquee, typeof title === 'string' ? title : undefined);

    const handlePointerEnter = (e: PointerEvent<HTMLDivElement>) => {
      mountLazyActions();
      startTitleMarquee();
      onPointerEnter?.(e);
    };

    const handlePointerLeave = (e: PointerEvent<HTMLDivElement>) => {
      stopTitleMarquee();
      onPointerLeave?.(e);
    };

    // Focus, not just the pointer: a keyboard user reaches the row by tabbing,
    // which never fires `pointerenter`. Without this the actions would be absent
    // from the tab order entirely rather than merely invisible.
    const handleFocus = (e: FocusEvent<HTMLDivElement>) => {
      mountLazyActions();
      onFocus?.(e);
    };

    const iconColor = active ? cssVar.colorText : cssVar.colorTextDescription;
    const textColor = titleColor ?? (active ? cssVar.colorText : cssVar.colorTextSecondary);
    const variant = active ? 'filled' : 'borderless';

    const { titlePrefix, titleSuffix, iconBelow, iconPostfix } = slots || {};
    // Link props for cmd+click support
    const linkProps = href
      ? {
          as: 'a' as const,
          href,
        }
      : {};

    const mergedStyle =
      href || disabled || style || metrics.radius !== undefined
        ? {
            ...(metrics.radius === undefined ? undefined : { borderRadius: metrics.radius }),
            ...(href ? { color: 'inherit', textDecoration: 'none' } : undefined),
            // `disabled` only blocks the click by itself — dim the row so the
            // blocked state is visible instead of a silently dead button.
            ...(disabled ? { cursor: 'not-allowed', opacity: 0.5 } : undefined),
            ...style,
          }
        : undefined;

    // A description stacks the title in a column, where `flex: 1` would grow it vertically.
    const titleStyle = description ? undefined : { flex: 1 };
    const titleNode = marquee ? (
      <Text color={textColor} fontSize={metrics.fontSize} style={{ ...titleStyle, minWidth: 0 }}>
        <span {...stylex.props(styles.marqueeViewport)} ref={titleViewportRef}>
          <span {...stylex.props(styles.marqueeText)} ref={titleTextRef}>
            {title}
          </span>
        </span>
      </Text>
    ) : (
      <Text
        color={textColor}
        ellipsis={{ tooltipWhenOverflow: true }}
        fontSize={metrics.fontSize}
        style={titleStyle}
      >
        {title}
      </Text>
    );

    const iconNode = icon && (
      <Center
        flex={'none'}
        // With a description the row is two lines tall; align the leading icon
        // to the title's first line (match its line-height) instead of letting
        // it center across both lines, which drops it into the gap.
        height={description ? metrics.lineHeight : metrics.iconBox}
        style={description ? { alignSelf: 'flex-start' } : undefined}
        width={metrics.iconBox}
      >
        {loading ? (
          <Spin size={iconSize} variant="network" />
        ) : (
          <Icon color={iconColor} icon={icon} size={iconSize} />
        )}
      </Center>
    );

    const Content = (
      <Block
        horizontal
        align={'center'}
        className={sx(styles.container, fallback.container, className).className}
        clickable={!disabled}
        data-nav-item=""
        gap={metrics.gap}
        height={description ? undefined : metrics.rowHeight}
        paddingBlock={description ? metrics.twoLinePaddingBlock : undefined}
        paddingInline={metrics.paddingInline}
        style={mergedStyle}
        variant={variant}
        onClick={(e) => {
          // Always prevent default <a> navigation for normal clicks to avoid full page reload.
          // This must run before any early return to ensure SPA navigation is never bypassed.
          if (href && !isModifierClick(e)) {
            e.preventDefault();
          }
          if (disabled) return;
          onClick?.(e);
        }}
        {...linkProps}
        {...rest}
        onFocus={handleFocus}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
      >
        {iconNode && iconBelow ? (
          <Flexbox
            align={'center'}
            flex={'none'}
            gap={2}
            style={description ? { alignSelf: 'flex-start' } : undefined}
            // Keep the icon column width so the title does not shift; a wider
            // label overflows evenly into the gaps around it.
            width={metrics.iconBox}
          >
            {iconNode}
            {iconBelow}
          </Flexbox>
        ) : (
          iconNode
        )}

        {iconPostfix}
        <Flexbox
          horizontal
          align={'center'}
          className={CONTENT_CLASS_NAME}
          data-nav-item-content=""
          flex={1}
          gap={8}
          style={{ overflow: 'hidden' }}
        >
          {titlePrefix}
          {description ? (
            <Flexbox flex={1} gap={metrics.twoLineGap} style={{ overflow: 'hidden' }}>
              {titleNode}
              {description}
            </Flexbox>
          ) : (
            titleNode
          )}
          {titleSuffix}
          {extra && (
            <Flexbox
              horizontal
              align={'center'}
              gap={2}
              justify={'flex-end'}
              onClick={(e) => {
                // Only block row navigation when `extra` holds an interactive
                // control (e.g. a button or menu trigger); passive status icons
                // like private locks and pin badges should let clicks open the row.
                if (isInteractiveExtraTarget(e.target, e.currentTarget)) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
            >
              {extra}
            </Flexbox>
          )}
        </Flexbox>
        {actions && (
          <Flexbox
            horizontal
            align={'center'}
            className={ACTION_CLASS_NAME}
            data-nav-item-actions=""
            gap={2}
            justify={'flex-end'}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {renderedActions}
          </Flexbox>
        )}
      </Block>
    );
    if (!contextMenuItems) return Content;
    return <ContextMenuTrigger items={contextMenuItems}>{Content}</ContextMenuTrigger>;
  },
);

NavItem.displayName = 'NavItem';

export default NavItem;
