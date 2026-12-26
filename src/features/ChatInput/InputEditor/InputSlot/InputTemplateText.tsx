import * as stylex from '@stylexjs/stylex';

import { styles } from './style';
import { parseInputTemplate } from './syntax';

/** Read-only template text: slots show as tinted hints without the `[[ ]]` marks. */
export const InputTemplateText = ({ template }: { template: string }) => (
  // One inline box, so a flex container does not lay the parts out as separate items.
  <span>
    {parseInputTemplate(template).map((segment, index) =>
      segment.type === 'slot' ? (
        <span key={index} {...stylex.props(styles.slot, styles.empty)}>
          {segment.hint}
        </span>
      ) : (
        segment.text
      ),
    )}
  </span>
);
