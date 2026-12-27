import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

const styles = stylex.create({
  // The key's name in words: the shared `Hotkey` draws Tab as an arrow, which few people read.
  key: {
    borderColor: cssVar.colorBorder,
    borderRadius: 4,
    borderStyle: 'solid',
    borderWidth: 1,
    flexShrink: 0,
    fontFamily: 'inherit',
    fontSize: 11,
    lineHeight: '16px',
    paddingInline: 5,
  },
  root: { gap: 8, alignItems: 'center', display: 'flex' },
  // The input is two lines high at least, so a longer guess can be read before it is taken.
  text: {
    overflow: 'hidden',
    display: '-webkit-box',
    minWidth: 0,
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
  },
});

interface NextMessageGhostProps {
  text: string;
}

/** The predicted next message in the empty input, with the key that takes it. */
const NextMessageGhost = memo<NextMessageGhostProps>(({ text }) => (
  <span data-testid={'next-message-ghost'} {...stylex.props(styles.root)}>
    <span {...stylex.props(styles.text)}>{text}</span>
    <kbd {...stylex.props(styles.key)}>Tab</kbd>
  </span>
));

NextMessageGhost.displayName = 'NextMessageGhost';

export default NextMessageGhost;
