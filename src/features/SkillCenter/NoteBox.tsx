import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

const styles = stylex.create({
  column: { flexDirection: 'column', gap: 10 },
  root: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderRadius: cssVar.borderRadius,
    display: 'flex',
    padding: 12,
  },
  row: { alignItems: 'center', gap: 12 },
});

/** Something to know about a skill, small and grey: the skill itself stays the loudest. */
const NoteBox = ({ children, row }: { children: ReactNode; row?: boolean }) => (
  <div role={'status'} {...stylex.props(styles.root, row ? styles.row : styles.column)}>
    {children}
  </div>
);

NoteBox.displayName = 'SkillNoteBox';

export default NoteBox;
