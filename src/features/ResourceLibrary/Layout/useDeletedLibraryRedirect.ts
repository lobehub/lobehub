import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { LIBRARY_INDEX_PATH } from '@/features/ResourceHome/paths';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';

/**
 * Where a library's pages go once the user deletes it, `null` while it exists.
 *
 * Its data goes away while the page is still open, so without this the explorer,
 * settings and permission pages would turn into "not found".
 */
export const useDeletedLibraryRedirect = (id?: string): string | null => {
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const isDeleted = useKnowledgeBaseStore(knowledgeBaseSelectors.isKnowledgeBaseDeleted(id));

  return isDeleted ? buildWorkspaceAwarePath(LIBRARY_INDEX_PATH, activeWorkspaceSlug) : null;
};
