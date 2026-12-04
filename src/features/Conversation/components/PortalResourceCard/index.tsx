'use client';

import { Center, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FileText } from 'lucide-react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { memo } from 'react';

import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { portalResourceTriggerMarker } from './markers.stylex';

const FOCUS_RING = {
  outlineWidth: { 'default': null, ':focus-visible': '2px' },
  outlineStyle: { 'default': null, ':focus-visible': 'solid' },
  outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
  outlineOffset: { 'default': null, ':focus-visible': '2px' },
} as const;

const styles = stylex.create({
  actionable: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: { 'default': null, ':hover': 'none' },
    ...FOCUS_RING,
  },
  avatar: {
    flex: 'none',
    alignSelf: 'stretch',
    borderInlineEndWidth: '1px',
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  // The card's main action: lobe-ui's primary Button tokens (fill, border, label on colorBgLayout).
  // It stays a non-interactive label because the whole trigger row already opens the resource.
  openLabel: {
    display: 'flex',
    alignItems: 'center',
    height: '28px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: cssVar.colorPrimary,
      [stylex.when.ancestor(':hover', portalResourceTriggerMarker)]: cssVar.colorPrimaryHover,
    },
    borderRadius: '6px',
    fontSize: '13px',
    fontWeight: 500,
    lineHeight: 1,
    color: cssVar.colorBgLayout,
    whiteSpace: 'nowrap',
    backgroundColor: {
      default: cssVar.colorPrimary,
      [stylex.when.ancestor(':hover', portalResourceTriggerMarker)]: cssVar.colorPrimaryHover,
    },
    backgroundImage: 'none',
  },
  // Secondary actions (e.g. Undo) sit a level below Open: a text button with no surface.
  actionButton: {
    cursor: 'pointer',
    height: '28px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: '6px',
    fontSize: '13px',
    lineHeight: 1,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    whiteSpace: 'nowrap',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillSecondary },
    backgroundImage: 'none',
    ...FOCUS_RING,
  },
  // A settled or in-flight secondary state (Undone, Rolling back, Conflict) is status, not a control.
  statusLabel: {
    display: 'flex',
    alignItems: 'center',
    height: '28px',
    paddingInline: '8px',
    fontSize: '13px',
    lineHeight: 1,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  container: {
    overflow: 'hidden',
    width: '100%',
    height: '64px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '12px',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  content: { overflow: 'hidden', minWidth: 0 },
  desc: { fontSize: '12px', lineHeight: 1.3, color: cssVar.colorTextTertiary },
  title: { fontWeight: 500, lineHeight: 1.35 },
  trigger: { overflow: 'hidden', minWidth: 0, height: '100%' },
});

export interface PortalResourceCardProps {
  className?: string;
  description?: ReactNode;
  icon?: ReactNode;
  onOpen?: () => void;
  onSecondaryAction?: () => void;
  openLabel?: ReactNode;
  secondaryAction?: ReactNode;
  secondaryActionLabel?: ReactNode;
  title: ReactNode;
  tooltip?: ReactNode;
}

const PortalResourceCard = memo<PortalResourceCardProps>(
  ({
    className,
    description,
    icon,
    openLabel,
    secondaryAction,
    secondaryActionLabel,
    title,
    tooltip,
    onOpen,
    onSecondaryAction,
  }) => {
    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (!onOpen) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;

      event.preventDefault();
      onOpen();
    };
    const handleSecondaryActionClick = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      onSecondaryAction?.();
    };

    // Mirrors the inline artifact card shell, while keeping portal-open behavior owned by callers.
    const card = (
      <Flexbox horizontal align={'center'} {...sx(styles.container, className)}>
        <Flexbox
          horizontal
          align={'center'}
          {...stylex.props(
            styles.trigger,
            onOpen && styles.actionable,
            portalResourceTriggerMarker,
          )}
          flex={1}
          role={onOpen ? 'button' : undefined}
          tabIndex={onOpen ? 0 : undefined}
          onClick={onOpen}
          onKeyDown={onOpen ? handleKeyDown : undefined}
        >
          <Center horizontal {...stylex.props(styles.avatar)} width={64}>
            {icon ?? <Icon icon={FileText} size={28} />}
          </Center>
          <Flexbox {...stylex.props(styles.content)} flex={1} gap={4} paddingInline={12}>
            <Text ellipsis {...stylex.props(styles.title)}>
              {title}
            </Text>
            {description && (
              <Text ellipsis {...stylex.props(styles.desc)}>
                {description}
              </Text>
            )}
          </Flexbox>
          {onOpen && openLabel && (
            <Flexbox flex={'none'} style={{ paddingInlineEnd: 10 }}>
              <div aria-hidden {...stylex.props(styles.openLabel)}>
                {openLabel}
              </div>
            </Flexbox>
          )}
        </Flexbox>
        {(secondaryAction || secondaryActionLabel) && (
          <Flexbox flex={'none'} style={{ paddingInlineEnd: 6 }}>
            {secondaryAction ?? (
              <>
                {onSecondaryAction ? (
                  <button
                    {...stylex.props(styles.actionButton)}
                    type={'button'}
                    onClick={handleSecondaryActionClick}
                  >
                    {secondaryActionLabel}
                  </button>
                ) : (
                  <div {...stylex.props(styles.statusLabel)}>{secondaryActionLabel}</div>
                )}
              </>
            )}
          </Flexbox>
        )}
      </Flexbox>
    );

    return tooltip ? (
      <Tooltip placement={'topLeft'} title={tooltip}>
        {card}
      </Tooltip>
    ) : (
      card
    );
  },
);

PortalResourceCard.displayName = 'PortalResourceCard';

export default PortalResourceCard;
