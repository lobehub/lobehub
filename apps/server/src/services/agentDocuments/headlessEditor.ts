import { AsyncLocalStorage } from 'node:async_hooks';

import {
  getHeadlessEditorPool,
  isHeadlessEditorUnavailableError,
  reportHeadlessEditorWorkerStartFailure,
} from '../headlessEditorWorker';
import type {
  AgentDocumentEditorSnapshot,
  AgentDocumentEditSnapshot,
  ApplyLiteXMLOperationsParams,
  ExportEditorDataSnapshotParams,
  HeadlessEditorJob,
  HeadlessEditorJobResult,
} from './headlessEditorJobs';
import { runHeadlessEditorJob } from './headlessEditorJobs';

export type {
  AgentDocumentEditorData,
  AgentDocumentEditorSnapshot,
  AgentDocumentEditSnapshot,
  AgentDocumentLiteXMLOperation,
} from './headlessEditorJobs';
export { createDocumentHeadlessEditor } from './headlessEditorJobs';

// @lobehub/editor's headless Lexical runtime keeps process-global node state while
// hydrating snapshots with stable ids. Concurrent document reads can therefore
// corrupt one another (or observe a partially initialized HeadlessEditor). Keep
// the complete create/hydrate/export/destroy lifecycle serialized.
let headlessEditorTail: Promise<void> = Promise.resolve();
const insideHeadlessEditorLock = new AsyncLocalStorage<true>();

/**
 * Runs `run` while no other headless editor exists in this process (see above).
 * Re-entrant: a caller already inside the lock runs straight through, so a step
 * that takes it can be composed into a larger one that does too.
 */
export const withHeadlessEditorLock = async <T>(run: () => Promise<T> | T): Promise<T> => {
  if (insideHeadlessEditorLock.getStore()) return run();

  const previous = headlessEditorTail;
  let release: () => void = () => {};
  headlessEditorTail = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;
  try {
    return await insideHeadlessEditorLock.run(true, run);
  } finally {
    release();
  }
};

/**
 * Runs one conversion on the headless editor worker threads, so a long document blocks one of
 * those threads instead of every request on this process. A conversion that runs past its
 * deadline, or a thread that crashes or runs out of memory, rejects with
 * `HeadlessEditorUnavailableError`; callers that can do without the editor snapshot degrade on it.
 *
 * Without a worker artifact (a dev server started without `build:file-parse-worker`, a unit test),
 * or when the runtime cannot start threads at all, the conversion runs here under the lock, as it
 * always did.
 */
const runJob = async <J extends HeadlessEditorJob>(
  job: J,
): Promise<HeadlessEditorJobResult<J['kind']>> => {
  const pool = getHeadlessEditorPool();

  if (pool) {
    try {
      return await pool.run(job);
    } catch (error) {
      if (!isHeadlessEditorUnavailableError(error) || error.reason !== 'start_failed') throw error;
      reportHeadlessEditorWorkerStartFailure(error);
    }
  }

  return withHeadlessEditorLock(
    () => runHeadlessEditorJob(job) as Promise<HeadlessEditorJobResult<J['kind']>>,
  );
};

export const createMarkdownEditorSnapshot = async (
  content: string,
): Promise<AgentDocumentEditorSnapshot> => runJob({ content, kind: 'markdownToSnapshot' });

const LITEXML_DOCUMENT_PATTERN = /^\s*(?:<\?xml[\s?]|<root[\s>])/;

const isJsonValueDocument = (content: string): boolean => {
  const trimmed = content.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;

  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
};

/**
 * Markdown snapshot for content written by an agent. Rejects input that would
 * silently become an empty document — most often LiteXML sent to a Markdown
 * write API — instead of saving the empty result and reporting success.
 */
export const createAgentMarkdownSnapshot = async (
  content: string,
): Promise<AgentDocumentEditorSnapshot> => {
  if (LITEXML_DOCUMENT_PATTERN.test(content)) {
    throw new Error(
      'Document content looks like LiteXML, but this API expects Markdown. Send Markdown, or use modifyNodes to edit nodes by id.',
    );
  }

  // Markdown consumes backslash escapes (`\"` → `"`) and reads `__…__` / `*…*`
  // as formatting, so a raw JSON body is silently rewritten into text that no
  // longer parses. Fenced code is stored verbatim.
  if (isJsonValueDocument(content)) {
    throw new Error(
      'Document content is raw JSON, but this API stores Markdown: Markdown parsing would drop backslash escapes and turn `__` or `*` into formatting, so the stored JSON would no longer parse. Nothing was saved. Wrap the JSON in a fenced code block (```json … ```); code blocks are stored exactly as written.',
    );
  }

  const snapshot = await createMarkdownEditorSnapshot(content);

  if (content.trim().length > 0 && snapshot.content.trim().length === 0) {
    throw new Error(
      'Document content produced an empty document after Markdown parsing; nothing was saved. Send the document body as Markdown.',
    );
  }

  return snapshot;
};

export const exportEditorDataSnapshot = async (
  params: ExportEditorDataSnapshotParams,
): Promise<AgentDocumentEditorSnapshot> => runJob({ kind: 'editorDataToSnapshot', params });

export const applyLiteXMLOperations = async (
  params: ApplyLiteXMLOperationsParams,
): Promise<AgentDocumentEditSnapshot> => runJob({ kind: 'applyLiteXML', params });
