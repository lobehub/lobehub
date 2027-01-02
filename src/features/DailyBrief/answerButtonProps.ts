import { cssVar } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';

import { styles } from './style';

interface AnswerButtonOptions {
  /** A goal brief writes its own answers and lays them out as quiet text buttons. */
  labelsLocalized?: boolean;
  /** The action the Agent advises (a goal's or a decision's `recommendedAction`). */
  recommendedActionKey?: string;
}

/**
 * Button props for one answer of a brief. A goal brief's answers are quiet text
 * buttons, the advised one a filled button — marked without a primary's weight.
 * Other briefs keep their round outlined buttons, and the advised one (a
 * decision's `recommendedAction`) is a primary, without the outlined buttons'
 * grey hover that would wash it out.
 */
export const answerButtonProps = (
  key: string,
  { labelsLocalized, recommendedActionKey }: AnswerButtonOptions,
) => {
  const recommended = !!recommendedActionKey && key === recommendedActionKey;

  if (labelsLocalized)
    return recommended
      ? { className: undefined, shape: 'round' as const, type: 'fill' as const }
      : {
          className: undefined,
          shape: undefined,
          style: { color: cssVar.colorTextSecondary },
          type: 'text' as const,
        };

  return recommended
    ? {
        className: stylex.props(styles.actionBtnPrimary).className,
        shape: 'round' as const,
        type: 'primary' as const,
      }
    : { shape: 'round' as const, type: 'default' as const };
};
