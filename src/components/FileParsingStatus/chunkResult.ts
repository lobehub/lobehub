import { AsyncTaskErrorType, AsyncTaskStatus, type FileParsingTask } from '@/types/asyncTask';

/**
 * Parsing finished and produced no chunks. Kept apart from "not parsed yet" (no
 * chunking task at all) so an empty result never reads as a file that was never
 * processed, nor as a blank count (#18051). The chunking task itself reports this
 * as a `NoChunkError`; a successful task with no chunk rows means the same.
 */
export const isZeroChunkResult = ({
  chunkCount,
  chunkingError,
  chunkingStatus,
}: Pick<FileParsingTask, 'chunkCount' | 'chunkingError' | 'chunkingStatus'>): boolean =>
  (chunkingStatus === AsyncTaskStatus.Success && chunkCount === 0) ||
  (chunkingStatus === AsyncTaskStatus.Error &&
    chunkingError?.name === AsyncTaskErrorType.NoChunkError);

/**
 * Why a file shows no chunk count: never parsed, parsed into zero chunks, or a
 * parse that is still running or failed. "Not parsed" and "zero chunks" need
 * different next steps — a parse versus a file with extractable text — so they
 * never share one label.
 */
export const getEmptyChunkState = (
  task: Pick<FileParsingTask, 'chunkCount' | 'chunkingError' | 'chunkingStatus'>,
): 'noChunk' | 'notParsed' | 'zeroChunk' => {
  if (isZeroChunkResult(task)) return 'zeroChunk';
  if (task.chunkingStatus) return 'noChunk';
  return 'notParsed';
};
