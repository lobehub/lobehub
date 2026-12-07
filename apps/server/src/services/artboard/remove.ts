import { ArtboardModel } from '@/database/models/artboard';
import { WorkModel } from '@/database/models/work';
import { FileService } from '@/server/services/file';

import { ArtboardServiceError } from './errors';
import { type ArtboardBlobStore, createFileServiceArtboardBlobStore } from './files';
import type { ArtboardShareOwner } from './publish/offline';
import { deleteTaskArtboardRecords, releaseTaskArtboards } from './taskCleanup';

/**
 * Delete one artboard and nothing else: its task stays. The rows go in one
 * transaction (structure and comments cascade); the share and the stored files
 * come down after, the same order the recycle-bin purge uses.
 */
export const deleteArtboard = async (
  owner: ArtboardShareOwner,
  artboardId: string,
  store: ArtboardBlobStore = createFileServiceArtboardBlobStore(
    () => new FileService(owner.db, owner.userId, owner.workspaceId),
  ),
) => {
  const row = await new ArtboardModel(owner.db, owner.userId, owner.workspaceId).findById(
    artboardId,
  );
  if (!row) throw new ArtboardServiceError('not_found', `Artboard "${artboardId}" was not found.`);

  const works = await new WorkModel(
    owner.db,
    owner.userId,
    owner.workspaceId,
  ).findArtboardWorksForTrash([artboardId]);
  const target = { artboardIds: [artboardId], works };

  await owner.db.transaction(async (tx) =>
    deleteTaskArtboardRecords({ ...owner, db: tx as unknown as typeof owner.db }, target),
  );
  await releaseTaskArtboards(owner, target, store);
  // The caller drops these cards from the Work lists it keeps.
  return { workIds: works.map((work) => work.id) };
};
