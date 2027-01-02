import type { AssistantContentBlock } from '@lobechat/types';

import {
  classifyEditedFile,
  CLOUD_SANDBOX_IDENTIFIER,
  normalizeScanPath,
  scanOperationFileEdits,
} from '../fileEditScan';
import type { EditedFileEntry, FileEditToolCallRecord } from '../fileEditScan/types';

/**
 * Map the display-layer tool payloads of one assistant round into the shared
 * scanner's record shape. Each `block.tools` entry is a
 * `ChatToolPayloadWithResult`, so its persisted `pluginState` is surfaced at
 * `tool.result.state` (see `FlatListBuilder.createAssistantGroupMessage`) — the
 * exact `state` the scanner reads for sandbox / codex / claude-code edits.
 */
export const collectFileEditToolCallRecords = (
  blocks: AssistantContentBlock[] = [],
): FileEditToolCallRecord[] =>
  blocks.flatMap((block) =>
    (block.tools ?? [])
      // A tool call with NO merged result never executed (still pending human
      // approval, or the run was interrupted first) — FlatListBuilder only
      // attaches `result` once a tool message exists. Without this guard the
      // scanner would fall back to `arguments.path` for sandbox write/edit
      // calls and show a file as edited that was never actually written.
      .filter((tool) => tool.result != null)
      .map((tool) => ({
        apiName: tool.apiName,
        arguments: tool.arguments,
        // A failed tool call surfaces its error on the merged result, mirroring
        // the server's `message_plugins.error`; the scanner skips such records.
        error: tool.result?.error,
        identifier: tool.identifier,
        state: tool.result?.state,
        toolCallId: tool.id,
      })),
  );

/**
 * Derive the aggregated edited-file entries for one operation's "edited N files"
 * card. Scans every tool call in the assistant group's blocks, then drops
 * entity-format files (pptx / xlsx / docx / pdf / …) whose last edit is
 * sandbox-backed — those surface through the `file` Work system (WorksSection /
 * WorkGallery) instead. An entity file last edited by a hetero source (codex /
 * claude-code / lobe-local-system / device-routed builtin-skills commands, including
 * entities detected from shell command text) registers NO file Work (registration
 * only exports from the cloud sandbox, see server `fileWorkRegistration`), so it
 * stays in the card — the only place it remains visible. HTML (artifact hosting) and every other file stay in the card
 * too.
 *
 * The sandbox-entity drop only applies when `hasWorkSurface` is true — i.e. the
 * round carries a work anchor (server-runtime operation), so a `file` Work can
 * actually exist. Legacy client-runtime rounds have no work registration; for
 * them the drop would make the file invisible on BOTH surfaces, so entries are
 * kept in the card instead.
 *
 * Purely derived from the message payload already in the store — nothing is
 * persisted. Callers must memoize on the blocks reference (see
 * the client's `useOperationEditedFiles`) so the scan runs once per snapshot.
 */
/**
 * An edited-file entry annotated with its content origin, so the card can route
 * a click to the right preview transport (sandbox live-read vs local/device
 * filesystem).
 */
export interface OperationEditedFile extends EditedFileEntry {
  /**
   * Whether the file's LAST edit came from the cloud sandbox — mirroring the
   * server's provenance rule, the terminal edit owns the file's content.
   */
  sandboxBacked: boolean;
}

export const deriveOperationEditedFiles = (
  blocks: AssistantContentBlock[] = [],
  hasWorkSurface = false,
): OperationEditedFile[] => {
  const records = collectFileEditToolCallRecords(blocks);
  if (records.length === 0) return [];

  const sandboxToolCallIds = new Set(
    records
      .filter((record) => record.identifier === CLOUD_SANDBOX_IDENTIFIER)
      .map((record) => record.toolCallId),
  );

  const entries = scanOperationFileEdits(records).map((entry): OperationEditedFile => {
    const lastSourceToolCallId = entry.sourceToolCallIds.at(-1);
    return {
      ...entry,
      sandboxBacked: !!lastSourceToolCallId && sandboxToolCallIds.has(lastSourceToolCallId),
    };
  });
  if (!hasWorkSurface) return entries;

  // Drop sandbox-backed entity files: their `file` Work card covers them.
  // Deleted entries stay — the file Work registrar skips `kind === 'deleted'`
  // (there is nothing left in the sandbox to export), so the card is the only
  // surface where a deleted entity file remains visible.
  return entries.filter(
    (entry) =>
      !(
        entry.kind !== 'deleted' &&
        classifyEditedFile(entry.path).category === 'entity' &&
        entry.sandboxBacked
      ),
  );
};

interface CoveringWork {
  event: { metadata?: { coveredPaths?: string[]; filePath?: string } | null };
}

const slashed = (path: string): string => {
  const unix = path.trim().replaceAll('\\', '/');
  if (!unix) return '';
  return normalizeScanPath(unix).replace(/\/+$/, '');
};

/**
 * Leave out the files a Work of the round already stands for:
 * - `coveredPaths`: exact match or directory prefix (`path === cover || path.startsWith(cover + '/')`).
 * - `filePath`: exact normalized equality only (never prefix-matched).
 */
export const withoutCoveredFiles = <T extends { path: string }>(
  entries: T[],
  works: readonly CoveringWork[],
): T[] => {
  const covered = works
    .flatMap((work) => work.event.metadata?.coveredPaths ?? [])
    .map(slashed)
    .filter(Boolean);
  const filePaths = new Set(
    works
      .map((work) => work.event.metadata?.filePath)
      .filter((p): p is string => typeof p === 'string' && p.length > 0)
      .map(slashed)
      .filter(Boolean),
  );
  if (covered.length === 0 && filePaths.size === 0) return entries;

  return entries.filter((entry) => {
    const path = slashed(entry.path);
    if (filePaths.has(path)) return false;
    return !covered.some((cover) => path === cover || path.startsWith(`${cover}/`));
  });
};
