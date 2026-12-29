import { AuvApiName } from '../../types';
import { AuvRunCommandRender } from './runCommand';

/** Computer Use result cards keyed by the stable builtin API name. */
export const AuvRenders = {
  [AuvApiName.runCommand]: AuvRunCommandRender,
};
