import { useEffect, useRef } from 'react';

import { useEditLock } from '@/features/EditLock';
import { documentLockClient } from '@/features/PageEditor/useDocumentLock';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { usePermission } from '@/hooks/usePermission';
import { revalidateReplica } from '@/libs/replica';
import { documentDetailResource } from '@/store/document/slices/document/projection';

interface SourceFileLockOptions {
  documentId: string;
  isDirty: boolean;
  ownerId: string;
  /** The surface only shows the file, so it takes no part in the lock. */
  readOnly?: boolean;
  /** A file other members can open. Personal and private ones have no lock. */
  shared: boolean;
}

/**
 * Whether I can type into a source file now: a page's rules (permission, access level, another
 * member's edit lock) without the page editor's store.
 */
export const useSourceFileLock = ({
  documentId,
  isDirty,
  ownerId,
  readOnly,
  shared,
}: SourceFileLockOptions) => {
  const { allowed } = usePermission('edit_own_content');
  const { canEditResource } = useResourceAccess('document', shared ? documentId : undefined);
  const canEdit = !readOnly && allowed && canEditResource;

  const lock = useEditLock({
    client: documentLockClient,
    enabled: shared && canEdit,
    isDirty,
    ownerId,
    resourceId: documentId,
  });

  // The other session wrote while it held the lock: start from its text once it lets go.
  const wasLocked = useRef(false);
  useEffect(() => {
    if (wasLocked.current && !lock.lockedByOther)
      void revalidateReplica(documentDetailResource, documentId);
    wasLocked.current = lock.lockedByOther;
  }, [documentId, lock.lockedByOther]);

  return {
    editable: canEdit && !lock.pending && !lock.lockedByOther,
    holderId: lock.lockedByOther ? lock.holderId : null,
    pending: lock.pending,
  };
};
