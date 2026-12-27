'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { MotionStyle, MotionValue } from 'motion/react';
import * as m from 'motion/react-m';
import { memo } from 'react';

const styles = stylex.create({
  bar: {
    blockSize: '8px',
    borderRadius: '4px',
    backgroundColor: cssVar.colorFillSecondary,
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'calc(8px - 3px * var(--t))',
    padding: 'calc(12px - 4px * var(--t))',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 'calc(8px - 2px * var(--t))',
  },
  cards: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    gap: 'calc(10px - 4px * var(--t))',
  },
  composer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    blockSize: 'calc(40px - 8px * var(--t))',
    marginBlockStart: 'auto',
    marginBlockEnd: 'calc(14px - 6px * var(--t))',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: 'calc(12px - 2px * var(--t))',
  },
  content: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: 'calc(14px - 6px * var(--t))',
    minInlineSize: 0,
    paddingBlockStart: 'calc(20px - 8px * var(--t))',
    paddingInline: 'calc(20px - 6px * var(--t))',
  },
  dot: {
    inlineSize: '8px',
    blockSize: '8px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorFill,
  },
  dots: {
    display: 'flex',
    gap: '4px',
    paddingBlockEnd: 'calc(8px - 4px * var(--t))',
    paddingInline: '4px',
  },
  heading: {
    inlineSize: '46%',
    blockSize: 'calc(12px - 2px * var(--t))',
    borderRadius: '4px',
    backgroundColor: cssVar.colorFill,
  },
  icon: {
    flex: 'none',
    inlineSize: 'calc(16px - 2px * var(--t))',
    blockSize: 'calc(16px - 2px * var(--t))',
    borderRadius: '4px',
    backgroundColor: cssVar.colorFill,
  },
  iconActive: {
    backgroundColor: cssVar.colorPrimary,
  },
  root: {
    position: 'relative',
    overflow: 'hidden',
    blockSize: '100%',
    backgroundImage: `linear-gradient(180deg, ${cssVar.colorBgLayout}, ${cssVar.colorBgContainer})`,
  },
  row: {
    display: 'flex',
    flex: 'none',
    gap: 'calc(10px - 2px * var(--t))',
    alignItems: 'center',
    blockSize: 'calc(28px - 6px * var(--t))',
    paddingInline: '8px',
    borderRadius: 'calc(8px - 2px * var(--t))',
  },
  rowActive: {
    backgroundColor: cssVar.colorFillTertiary,
  },
  send: {
    inlineSize: 'calc(22px - 4px * var(--t))',
    blockSize: 'calc(22px - 4px * var(--t))',
    borderRadius: '50%',
    backgroundColor: cssVar.colorPrimary,
  },
  sidebar: {
    overflow: 'hidden',
    display: 'flex',
    flex: 'none',
    flexDirection: 'column',
    gap: 'calc(2px - 1px * var(--t))',
    inlineSize: '132px',
    paddingBlock: 'calc(10px - 4px * var(--t))',
    paddingInline: '6px',
    borderInlineEndWidth: '1px',
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgLayout,
  },
  window: {
    position: 'absolute',
    insetBlockStart: '20px',
    insetBlockEnd: 0,
    insetInline: '40px',
    overflow: 'hidden',
    display: 'flex',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderBlockEndWidth: 0,
    borderStartStartRadius: '12px',
    borderStartEndRadius: '12px',
    backgroundColor: cssVar.colorBgContainer,
    boxShadow: '0 8px 24px -12px rgba(0, 0, 0, 18%)',
  },
});

const ROW_WIDTHS = ['62%', '48%', '70%', '55%', '40%', '66%', '52%', '60%', '44%'];
const CARD_WIDTHS = [
  ['70%', '40%'],
  ['55%', '52%'],
  ['62%', '35%'],
];

const DensityMotion = memo<{ progress: MotionValue<number> }>(({ progress }) => (
  <m.div aria-hidden style={{ '--t': progress, 'height': '100%' } as MotionStyle}>
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.window)}>
        <div {...stylex.props(styles.sidebar)}>
          <div {...stylex.props(styles.dots)}>
            <span {...stylex.props(styles.dot)} />
            <span {...stylex.props(styles.dot)} />
            <span {...stylex.props(styles.dot)} />
          </div>
          {ROW_WIDTHS.map((width, index) => (
            <div {...stylex.props(styles.row, index === 0 && styles.rowActive)} key={width + index}>
              <span {...stylex.props(styles.icon, index === 0 && styles.iconActive)} />
              <span className={stylex.props(styles.bar).className} style={{ width }} />
            </div>
          ))}
        </div>
        <div {...stylex.props(styles.content)}>
          <span {...stylex.props(styles.heading)} />
          <div {...stylex.props(styles.cards)}>
            {CARD_WIDTHS.map(([first, second], index) => (
              <div {...stylex.props(styles.card)} key={index}>
                <span {...stylex.props(styles.icon)} />
                <span className={stylex.props(styles.bar).className} style={{ width: first }} />
                <span
                  className={stylex.props(styles.bar).className}
                  style={{ opacity: 0.6, width: second }}
                />
              </div>
            ))}
          </div>
          <div {...stylex.props(styles.composer)}>
            <span {...stylex.props(styles.send)} />
          </div>
        </div>
      </div>
    </div>
  </m.div>
));

DensityMotion.displayName = 'WhatsNewDensityMotion';

export default DensityMotion;
