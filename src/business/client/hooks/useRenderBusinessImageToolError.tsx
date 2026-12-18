import type { IAsyncTaskError } from '@lobechat/types';
import type { ReactNode } from 'react';

export interface ImageToolGenerationLike {
  error?: IAsyncTaskError | null;
}

export const useRenderBusinessImageToolError = (
  _generations: readonly ImageToolGenerationLike[],
): ReactNode => null;
