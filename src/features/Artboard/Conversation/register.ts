import { ArtboardApiName } from '@lobechat/builtin-tool-artboard';
import { registerBuiltinRenders } from '@lobechat/builtin-tools/renders';
import type { BuiltinRender } from '@lobechat/types';

import BoardCard from './BoardCard';
import { ARTBOARD_TOOL } from './tool';

let registered = false;

export const registerArtboardTool = () => {
  if (registered) return;
  registered = true;
  // Not a view tool: the Work card under the reply already shows the board, so
  // this one folds away with the rest of the run.
  registerBuiltinRenders({
    [ARTBOARD_TOOL]: {
      [ArtboardApiName.createArtboard]: BoardCard as BuiltinRender,
      [ArtboardApiName.updateArtboard]: BoardCard as BuiltinRender,
    },
  });
};
