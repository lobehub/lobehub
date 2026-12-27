import type { BuiltinRender } from '@lobechat/types';

import { ArtboardApiName } from '../../types';
import ReadArtboardFile from './ReadArtboardFile';

export const ArtboardRenders: Record<string, BuiltinRender> = {
  [ArtboardApiName.readArtboardFile]: ReadArtboardFile as BuiltinRender,
};
