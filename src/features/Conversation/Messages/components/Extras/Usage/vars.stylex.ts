import * as stylex from '@stylexjs/stylex';

/**
 * Geometry of the model mark at the start of the usage row. The defaults keep
 * the icon at its own width beside the name; a row that sits under step rows
 * overrides both so the mark centers on the step status column and the name
 * starts on the step title column.
 */
export const usageModelVars = stylex.defineVars({
  iconGap: '4px',
  iconSlot: 'auto',
});
