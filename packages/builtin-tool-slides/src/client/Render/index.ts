import type { BuiltinRender } from '@lobechat/types';

import { SlidesApiName } from '../../types';
import EditSlides from './EditSlides';

/** A created deck shows as a file card of the message; only edits need their own view. */
export const SlidesRenders: Record<string, BuiltinRender> = {
  [SlidesApiName.editSlides]: EditSlides as BuiltinRender,
};
