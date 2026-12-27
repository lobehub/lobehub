import * as stylex from '@stylexjs/stylex';

import { styles as actionTagStyles } from '@/features/ChatInput/InputEditor/ActionTag/style';

const styles = stylex.create({
  // A chip in the composer is an atom; in a reply it is part of the sentence,
  // so its name is selected and copied with the text around it.
  link: { textDecorationLine: 'none', userSelect: 'text' },
});

/** A skill link wears the same chip a skill mentioned in the composer does. */
export const skillChipProps = {
  icon: stylex.props(actionTagStyles.actionTagIcon),
  label: stylex.props(actionTagStyles.actionTagLabel),
  root: stylex.props(
    actionTagStyles.actionTag,
    actionTagStyles.skillTag,
    actionTagStyles.clickable,
    styles.link,
  ),
};
