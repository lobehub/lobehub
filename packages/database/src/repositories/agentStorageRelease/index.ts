import { FileSource } from '@lobechat/types';

import { FileModel } from '../../models/file';
import type { FileItem } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentDocumentRepository } from '../agentDocument';
import { FileDeletionRepository } from '../fileDeletion';

export interface AgentStorageReleaseOptions {
  /** Rows the same delete removes outside the agents' own FK cascade (legacy session-only rows). */
  extraScope?: { messageIds?: string[]; sessionIds?: string[]; topicIds?: string[] };
  /** The switch `FileModel.deleteMany` takes: `serverDBEnv.REMOVE_GLOBAL_FILE` on the server. */
  removeGlobalFile?: boolean;
}

export interface AgentStorageRelease<T> {
  /** File rows whose stored objects the caller removes once its transaction commits. */
  releasedFiles: FileItem[];
  result: T;
}

/**
 * Releases the storage only some agents held when they are permanently deleted.
 * An agent's FK cascade drops its document bindings, share rows and messages,
 * but the files behind them carry no FK to the agent: its documents' uploads,
 * its share visitors' uploads and its tool-result images would stay counted
 * toward the owner's storage with nothing left able to show or delete them.
 *
 * Use when:
 * - Any path hard-deletes `agents` rows (recycle-bin purge, agent / group /
 *   project deletes, eval cleanup).
 *
 * Call stack:
 *
 * AgentDeletionRepository / AgentGroupRepository / trash agent handler
 *   -> AgentStorageReleaseRepository.deleteAgents
 *     -> AgentDocumentRepository.permanentlyDeleteByAgents
 *     -> FileModel (share uploads, tool-result images, unreferenced uploads)
 */
export class AgentStorageReleaseRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /**
   * Run `deleteAgents` with the storage only those agents held released around it.
   *
   * Expects:
   * - `db` is the caller's transaction, and `deleteAgents` deletes exactly
   *   `agentIds` (plus `extraScope`) through that same transaction.
   *
   * Returns:
   * - `deleteAgents`' result and the files whose objects to remove after commit.
   */
  async deleteAgents<T>(
    agentIds: string[],
    deleteAgents: () => Promise<T>,
    options: AgentStorageReleaseOptions = {},
  ): Promise<AgentStorageRelease<T>> {
    if (agentIds.length === 0) return { releasedFiles: [], result: await deleteAgents() };

    const { extraScope, removeGlobalFile = true } = options;
    const fileModel = new FileModel(this.db, this.userId, this.workspaceId);
    const fileDeletion = new FileDeletionRepository(this.db, this.userId, this.workspaceId);

    // Read while the messages showing these images still exist; images a
    // surviving message or Work still shows are filtered out after the delete.
    const toolResultFileIds = await fileDeletion.findToolResultImageFileIds({
      ...extraScope,
      agentIds,
    });
    // The cascade drops the agents' document bindings but would strand the
    // documents and their hidden uploads.
    const documentFileIds = await new AgentDocumentRepository(
      this.db,
      this.userId,
      this.workspaceId,
    ).permanentlyDeleteByAgents(agentIds);
    // Visitor uploads count toward the owner but no library delete reaches
    // them; the share rows naming them cascade away with the agents.
    const shareFiles = await fileDeletion.deleteAgentShareFilesByAgents(agentIds, removeGlobalFile);

    const result = await deleteAgents();

    const toolResultFiles = await fileDeletion.deleteUnreferencedToolResultFiles(
      toolResultFileIds,
      removeGlobalFile,
    );
    const documentFiles: FileItem[] = [];
    for (const fileId of documentFileIds) {
      const file = await fileModel.deleteUnreferenced(fileId, {
        removeGlobalFile,
        source: FileSource.AgentDocument,
      });
      if (file) documentFiles.push(file);
    }

    return { releasedFiles: [...documentFiles, ...shareFiles, ...toolResultFiles], result };
  }
}
