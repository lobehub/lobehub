export type HomeWorkingDirectoryView = 'hidden' | 'interactive' | 'readonly';

export interface ResolveHomeWorkingDirectoryStateParams {
  canConfigureResource: boolean;
  stagedDirectoryId?: string;
  surfaces: readonly string[];
}

/**
 * Decide how the Home composer surfaces the working-directory picker beside the
 * device switcher:
 * - Only when the resolved execution target exposes a browsable `workingDirectory`
 *   and no project folder is already staged (the device switcher owns that slot).
 * - Members without edit access to a workspace-shared agent still see the bound
 *   directory read-only behind the standard access tooltip.
 */
export const resolveHomeWorkingDirectoryState = ({
  canConfigureResource,
  stagedDirectoryId,
  surfaces,
}: ResolveHomeWorkingDirectoryStateParams): HomeWorkingDirectoryView => {
  if (!surfaces.includes('workingDirectory') || stagedDirectoryId) return 'hidden';

  return canConfigureResource ? 'interactive' : 'readonly';
};
