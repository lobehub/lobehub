import { ArtboardApiName } from '@lobechat/builtin-tool-artboard';
import { registerBuiltinRenders } from '@lobechat/builtin-tools/renders';
import type { BuiltinRender } from '@lobechat/types';

import { registerViewTool } from '@/features/Conversation/Messages/AssistantGroup/toolRenderRules';

import BoardCard from './BoardCard';
import { ARTBOARD_TOOL } from './tool';

let registered = false;

export const registerArtboardTool = () => {
  if (registered) return;
  registered = true;
  registerViewTool(ARTBOARD_TOOL, [ArtboardApiName.createArtboard, ArtboardApiName.updateArtboard]);
  registerBuiltinRenders({
    [ARTBOARD_TOOL]: {
      [ArtboardApiName.createArtboard]: BoardCard as BuiltinRender,
      [ArtboardApiName.updateArtboard]: BoardCard as BuiltinRender,
    },
  });
};
