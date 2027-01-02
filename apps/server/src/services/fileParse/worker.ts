// Entry of the parse worker process (bundled by scripts/buildFileParseWorker.mts). One child per
// task: the job arrives over IPC, the outcome goes back as one message. It runs parsers
// that can hold the CPU for tens of seconds, which is why it is not on the request thread.
// Keep the imports to parsing libraries: no document service, database or auth code.

import { detectFormat, parseDataset } from '@lobechat/eval-dataset-parser';
import { isFileParseBudgetError, loadFile, UnsupportedFileTypeError } from '@lobechat/file-loaders';
import { preflightXlsxZip } from '@lobechat/file-loaders/src/xlsxBudget';
import { stripNullBytes } from '@lobechat/utils/sanitizeNullBytes';

import { ChunkingLoader } from '@/libs/document-loaders';

import { capParsedFileDocument, stripPageWrappers } from '../document/parsedFileCap';
import { assertChunkResultWithinLimits, ChunkOutputTooLargeError } from './chunkLimits';
import { assertFileLoaded } from './loadedFile';
import type { FileParseJob, FileParseWorkerMessage, SerializedWorkerError } from './protocol';
import {
  BUDGET_ERROR_NAME,
  OUTPUT_TOO_LARGE_ERROR_NAME,
  UNSUPPORTED_FILE_TYPE_ERROR_NAME,
} from './protocol';

/**
 * Same format decision `parseDataset` makes (explicit format, else file name, else the bytes),
 * so an xlsx cannot reach SheetJS without the zip preflight by naming or auto-detecting around it.
 */
const runDataset = async (job: Extract<FileParseJob, { kind: 'dataset' }>) => {
  const { content, options } = job;
  const format =
    options?.format && options.format !== 'auto'
      ? options.format
      : detectFormat(content, options?.filename);
  if (format === 'xlsx' && typeof content !== 'string') await preflightXlsxZip(content);
  return parseDataset(content, options);
};

/**
 * The knowledge-base splitter, on the raw loader: never the wrapper that sends the job here (that
 * would queue the job behind itself). An xlsx passes the zip preflight inside `ExcelLoader`, before
 * exceljs inflates anything. The result is measured, not cut: it is copied back to the request
 * thread whole or the job fails.
 */
const runChunk = async (job: Extract<FileParseJob, { kind: 'chunk' }>) =>
  assertChunkResultWithinLimits(
    await new ChunkingLoader().partitionContent(job.filename, job.content),
  );

const runJob = async (job: FileParseJob) => {
  if (job.kind === 'dataset') return runDataset(job);
  if (job.kind === 'chunk') return runChunk(job);

  const loaded = assertFileLoaded(await loadFile(job.filePath));
  return capParsedFileDocument(job.mode === 'document' ? stripPageWrappers(loaded) : loaded);
};

const serializeError = (error: unknown): SerializedWorkerError => {
  if (error instanceof ChunkOutputTooLargeError) {
    return { message: error.message, name: OUTPUT_TOO_LARGE_ERROR_NAME };
  }
  if (error instanceof UnsupportedFileTypeError) {
    return {
      fileType: error.fileType,
      message: error.message,
      name: UNSUPPORTED_FILE_TYPE_ERROR_NAME,
    };
  }
  if (isFileParseBudgetError(error)) {
    return {
      budget: { actual: error.actual, limit: error.limit, reason: error.reason },
      message: error.message,
      name: BUDGET_ERROR_NAME,
    };
  }
  const { message, name } = error instanceof Error ? error : new Error(String(error));
  return { message, name };
};

if (!process.send) throw new Error('fileParseWorker requires an IPC channel');
process.once('message', async (job: FileParseJob) => {
  let message: FileParseWorkerMessage;
  try {
    // PostgreSQL stores no NUL, and files have them where nobody looks: many scanners end the
    // properties of a PDF with one. Without this such a file could never be saved.
    message = { type: 'result', value: stripNullBytes(await runJob(job)) };
  } catch (error) {
    message = { error: serializeError(error), type: 'error' };
  }
  process.send!(message, (error: Error | null) => process.exit(error ? 1 : 0));
});
