'use client';

import { Checkbox, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import SkillIcon from '@/features/Marketplace/Skills/SkillIcon';
import { densityTokens } from '@/styles/density.stylex';

import SkillName from './SkillName';

export type SkillLayout = 'grid' | 'list';

const NARROW = '@container (max-width: 640px)';

const styles = stylex.create({
  action: {
    alignItems: 'center',
    display: 'flex',
    flex: 'none',
    gap: 4,
  },
  // The same width in every row, so the columns line up whatever a row has to offer.
  actionList: {
    justifyContent: 'flex-end',
    minWidth: { default: 72, [NARROW]: 0 },
  },
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: 'pointer',
    display: 'flex',
    minWidth: 0,
    transitionDuration: '0.2s',
    transitionProperty: 'border-color, opacity',
  },
  cardGrid: { flexDirection: 'column' },
  cardList: {
    alignItems: 'center',
    gap: densityTokens['--lobe-density-space-xl'],
    minHeight: 58,
    paddingBlock: 8,
    paddingInline: 14,
  },
  current: { borderColor: { 'default': cssVar.colorText, ':hover': cssVar.colorText } },
  description: {
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    color: cssVar.colorTextSecondary,
    display: '-webkit-box',
    fontSize: 13,
    lineHeight: '20px',
    minHeight: 40,
    overflow: 'hidden',
    paddingInline: 14,
  },
  descriptionList: {
    display: { default: 'block', [NARROW]: 'none' },
    flex: '2',
    minWidth: 0,
  },
  footer: {
    alignItems: 'center',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    display: 'flex',
    gap: 8,
    height: 40,
    justifyContent: 'space-between',
    marginBlockStart: 12,
    paddingInlineEnd: 10,
    paddingInlineStart: 14,
  },
  footerEnd: {
    alignItems: 'center',
    display: 'flex',
    flex: 'none',
    gap: 6,
  },
  footerEndList: {
    justifyContent: 'flex-end',
    minWidth: { default: 160, [NARROW]: 0 },
  },
  // Four columns at most: a column is never narrower than a quarter of the row.
  grid: {
    display: 'grid',
    gap: densityTokens['--lobe-density-space-base'],
    gridTemplateColumns: `repeat(auto-fill, minmax(max(min(240px, 100%), calc((100% - 3 * ${densityTokens['--lobe-density-space-base']}) / 4)), 1fr))`,
  },
  head: {
    alignItems: 'center',
    display: 'flex',
    gap: 10,
    minHeight: 64,
    paddingBlockEnd: 8,
    paddingBlockStart: 14,
    paddingInline: 14,
  },
  headList: {
    alignItems: 'center',
    display: 'flex',
    flex: '1.4',
    gap: 10,
    minWidth: 0,
  },
  list: {
    containerType: 'inline-size',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  off: { opacity: { 'default': 0.55, ':hover': 1 } },
  status: {
    display: { default: 'flex', [NARROW]: 'none' },
    flex: '1.6',
    minWidth: 0,
  },
});

export const SkillGrid = ({ children, layout }: { children: ReactNode; layout: SkillLayout }) => (
  <div {...stylex.props(layout === 'list' ? styles.list : styles.grid)}>{children}</div>
);

interface SkillTileProps {
  /** The one thing to do with the skill from here: a button or a switch. */
  action?: ReactNode;
  current?: boolean;
  description?: string | null;
  layout: SkillLayout;
  name: string;
  /** Switched off here, and kept in place until the page is left. */
  off?: boolean;
  onOpen: () => void;
  /** Set while skills are being picked: the whole card is the checkbox then. */
  picked?: boolean;
  status?: ReactNode;
  title: string;
  /** Who has it, and the way to change that. */
  users?: ReactNode;
}

/** One skill as a card, or as a row of the list. */
export const SkillTile = ({
  action,
  current,
  description,
  layout,
  name,
  off,
  onOpen,
  picked,
  status,
  title,
  users,
}: SkillTileProps) => {
  const list = layout === 'list';
  // What sits on the card answers for itself.
  const stop = {
    onClick: (event: React.MouseEvent) => event.stopPropagation(),
    onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
  };
  const picking = picked !== undefined;

  const head = (
    <div {...stylex.props(list ? styles.headList : styles.head)}>
      {picking && <Checkbox checked={picked} style={{ pointerEvents: 'none' }} tabIndex={-1} />}
      <SkillIcon size={ICON_DISPLAY_SIZE[list ? 'sm' : 'md']} />
      <SkillName name={name} title={title} />
      {!list && !picking && action && (
        <div {...stylex.props(styles.action)} {...stop}>
          {action}
        </div>
      )}
    </div>
  );
  const end = (users || list) && (
    <div {...stylex.props(styles.footerEnd, list && styles.footerEndList)} {...stop}>
      {users}
    </div>
  );

  return (
    <div
      aria-checked={picked}
      aria-label={title}
      role={picking ? 'checkbox' : 'button'}
      tabIndex={0}
      {...stylex.props(
        styles.card,
        list ? styles.cardList : styles.cardGrid,
        (current || picked) && styles.current,
        off && styles.off,
      )}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onOpen();
      }}
    >
      {head}
      {list ? (
        <>
          <div {...stylex.props(styles.descriptionList)}>
            <Text ellipsis fontSize={13} type={'secondary'}>
              {description}
            </Text>
          </div>
          <div {...stylex.props(styles.status)}>{status}</div>
          {!picking && (
            <div {...stylex.props(styles.action, styles.actionList)} {...stop}>
              {action}
            </div>
          )}
          {end}
        </>
      ) : (
        <>
          <div title={description ?? undefined} {...stylex.props(styles.description)}>
            {description}
          </div>
          <div {...stylex.props(styles.footer)}>
            <Flexbox flex={1} style={{ minWidth: 0 }}>
              {status}
            </Flexbox>
            {end}
          </div>
        </>
      )}
    </div>
  );
};

SkillTile.displayName = 'SkillTile';
