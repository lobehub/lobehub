import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

const styles = stylex.create({
  // Scrolls by itself; on a low window it keeps enough height to read, and the panel scrolls instead.
  body: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    minHeight: 400,
  },
});

/** One skill in the panel: what it is on top, and the skill itself in the rest of the height. */
const PanelLayout = ({ children, intro }: { children: ReactNode; intro: ReactNode }) => (
  <>
    <Flexbox flex={'none'} gap={16} padding={16}>
      {intro}
    </Flexbox>
    <div {...stylex.props(styles.body)}>{children}</div>
  </>
);

PanelLayout.displayName = 'SkillPanelLayout';

export default PanelLayout;
