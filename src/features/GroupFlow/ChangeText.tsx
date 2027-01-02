import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo } from 'react';

import Clamp from './Clamp';
import { diffText } from './textDiff';

const styles = stylex.create({
  added: { borderRadius: '3px', backgroundColor: cssVar.colorSuccessBgHover },
  block: { display: 'block' },
  removed: { color: cssVar.colorTextQuaternary, textDecoration: 'line-through' },
  same: { color: cssVar.colorTextSecondary },
  text: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
});

/** Five lines, whatever the length of the text. */
const MAX_HEIGHT = 110;

/** What changed in a text people wrote: only the places that differ, or the new one in full. */
const ChangeText = memo<{ after: string; before?: string }>(({ after, before }) => {
  const parts = useMemo(() => (before ? diffText(before, after) : undefined), [after, before]);

  return (
    <Clamp maxHeight={MAX_HEIGHT}>
      <div {...stylex.props(styles.text)}>
        {parts ? (
          parts.map((part, index) => (
            <span key={index} {...stylex.props(styles[part.type])}>
              {part.text}
            </span>
          ))
        ) : (
          <>
            {after}
            {before && <span {...stylex.props(styles.block, styles.removed)}>{before}</span>}
          </>
        )}
      </div>
    </Clamp>
  );
});

ChangeText.displayName = 'FlowChangeText';

export default ChangeText;
