import { splitImportPayload } from '@lobechat/heterogeneous-agents/importPayload';
import type { HeteroSessionDigest, HeteroSessionImportSource } from '@lobechat/types';

import { electronHeteroSessionService } from '@/services/electron/heteroSession';
import { topicService } from '@/services/topic';

import { deriveSessionStatus, type ImportRowState, selectable } from './utils';

/**
 * Import one local session into an agent. A long transcript can exceed the
 * request body cap (413), so it goes up in ordered chunks; the server dedupes
 * on the topic client id, so every chunk just appends.
 */
export const importHeteroSession = async (
  agentId: string,
  digest: HeteroSessionDigest,
): Promise<ImportRowState> => {
  const payload = await electronHeteroSessionService.readLocalSession({
    filePath: digest.filePath,
    source: digest.source,
  });
  if (!payload) return { ok: false };
  let inserted = 0;
  for (const chunk of splitImportPayload(payload)) {
    const [result] = await topicService.importHeteroSessions({ agentId, sessions: [chunk] });
    // the topic was deleted by the user — nothing more to send for this session
    if (result?.skippedReason) return { inserted: 0, ok: true, skipped: true };
    inserted += result?.insertedMessages ?? 0;
  }
  return { inserted, ok: true };
};

export interface SyncHistoryResult {
  failed: number;
  messages: number;
  sessions: number;
  skipped: number;
}

/**
 * Bring every not-yet-imported local session of one source (Claude Code / Codex)
 * into the given agent. Safe to repeat: sessions already imported and unchanged
 * are left out, grown ones only append their new part.
 */
export const syncHistoryToAgent = async (params: {
  agentId: string;
  isCancelled?: () => boolean;
  source: HeteroSessionImportSource;
}): Promise<SyncHistoryResult> => {
  const { agentId, source, isCancelled } = params;
  const result: SyncHistoryResult = { failed: 0, messages: 0, sessions: 0, skipped: 0 };

  const [{ groups }, status] = await Promise.all([
    electronHeteroSessionService.listLocalSessions(),
    topicService.getHeteroSessionImportStatus(),
  ]);

  const digests = groups
    .filter((g) => g.source === source && g.dirPref !== 'ignored')
    .flatMap((g) => g.sessions)
    .filter((d) => selectable(deriveSessionStatus(d, status)));

  for (const digest of digests) {
    if (isCancelled?.()) break;
    try {
      const state = await importHeteroSession(agentId, digest);
      if (typeof state !== 'object' || !state.ok) result.failed += 1;
      else if (state.skipped) result.skipped += 1;
      else {
        result.sessions += 1;
        result.messages += state.inserted;
      }
    } catch {
      result.failed += 1;
    }
  }
  return result;
};
