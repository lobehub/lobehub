// The headless editor conversions themselves, free of any locking or threading. They run on the
// headless editor worker thread (`services/headlessEditorWorker/worker.ts`), or under
// `withHeadlessEditorLock` on the request thread when no worker is available. Keep the imports
// to editor code: the worker bundles this module and must not pull in database or auth code.
import {
  anchorInsertByText,
  canApplyAsReviewDiff,
  describeLiteXMLEditStep,
  describeQuotedIds,
  findLiteXMLEditStepProblem,
  findMalformedLiteXML,
  getReferencedIds,
  indexLiteXMLDocument,
  normalizeLiteXMLFragment,
  planLiteXMLEditSteps,
  repairLiteXML,
  RichListDocumentPlugin,
} from '@lobechat/editor-runtime';
import type { HeadlessEditorOptions, HeadlessLiteXMLOperation } from '@lobehub/editor/headless';
import { createHeadlessEditor, DEFAULT_HEADLESS_EDITOR_PLUGINS } from '@lobehub/editor/headless';
import type { SerializedEditorState, SerializedLexicalNode } from 'lexical';

import { EMPTY_EDITOR_STATE } from '@/libs/editor/constants';
import { isValidEditorData } from '@/libs/editor/isValidEditorData';

import { AgentDocumentEditRejectedError } from './editRejectedError';

export type AgentDocumentEditorData = Record<string, any>;

export type AgentDocumentLiteXMLOperation =
  | {
      action: 'insert';
      afterId: string;
      litexml: string;
    }
  | {
      action: 'insert';
      beforeId: string;
      litexml: string;
    }
  | {
      action: 'modify';
      litexml: string | string[];
    }
  | {
      action: 'remove';
      id: string;
    };

const toHeadlessLiteXMLOperation = (
  operation: AgentDocumentLiteXMLOperation,
  delay: boolean,
): HeadlessLiteXMLOperation => {
  switch (operation.action) {
    case 'insert': {
      return 'beforeId' in operation
        ? {
            action: 'insert',
            beforeId: operation.beforeId,
            delay,
            litexml: normalizeLiteXMLFragment(operation.litexml),
          }
        : {
            action: 'insert',
            afterId: operation.afterId,
            delay,
            litexml: normalizeLiteXMLFragment(operation.litexml),
          };
    }

    case 'modify': {
      return {
        action: 'replace',
        delay,
        litexml: operation.litexml,
      };
    }

    case 'remove': {
      return {
        action: 'remove',
        delay,
        id: operation.id,
      };
    }
  }
};

const repairOperation = (
  operation: AgentDocumentLiteXMLOperation,
): AgentDocumentLiteXMLOperation => {
  switch (operation.action) {
    case 'insert': {
      return { ...operation, litexml: repairLiteXML(operation.litexml) };
    }
    case 'modify': {
      const { litexml } = operation;
      return {
        ...operation,
        litexml: Array.isArray(litexml) ? litexml.map(repairLiteXML) : repairLiteXML(litexml),
      };
    }
    case 'remove': {
      return operation;
    }
  }
};

const NOTHING_SAVED_HINT =
  'No operations were saved. Call readDocument to get the current node ids, then retry the whole batch.';

export interface AgentDocumentEditorSnapshot {
  content: string;
  editorData: AgentDocumentEditorData;
  litexml?: string;
  recoveredFromMarkdown?: true;
}

export interface AgentDocumentEditSnapshot extends AgentDocumentEditorSnapshot {
  previousEditorData: AgentDocumentEditorData;
}

export interface LoadEditorStateParams {
  editorData?: AgentDocumentEditorData | null;
  fallbackContent?: string;
}

export type ExportEditorDataSnapshotParams = LoadEditorStateParams & { litexml?: boolean };

export type ApplyLiteXMLOperationsParams = LoadEditorStateParams & {
  operations: AgentDocumentLiteXMLOperation[];
};

// Documents render in PageEditor, which keeps `$...$` as plain text because
// business writing uses dollar amounts far more than inline formulas. Parse
// Markdown the same way here so CLI and agent writes don't mint inline math
// nodes the editor itself would never create. Block `$$` math is unaffected.
type HeadlessEditorPlugin = NonNullable<HeadlessEditorOptions['plugins']>[number];

const DOCUMENT_HEADLESS_PLUGINS = DEFAULT_HEADLESS_EDITOR_PLUGINS.map(
  (plugin): HeadlessEditorPlugin =>
    !Array.isArray(plugin) && plugin.pluginName === 'MathPlugin'
      ? [plugin, { enableInlineMath: false }]
      : plugin,
);

// Pages hold what PageEditor's own plugins put in them. A headless editor that
// lacks one of those exports Markdown that disagrees with the page, and drops
// the plugin's node state when it seeds a collaboration room.
const PAGE_DOCUMENT_PLUGINS = [RichListDocumentPlugin as unknown as HeadlessEditorPlugin];

export const createDocumentHeadlessEditor = (
  options?: Pick<HeadlessEditorOptions, 'additionalPlugins'>,
) =>
  createHeadlessEditor({
    additionalPlugins: [...PAGE_DOCUMENT_PLUGINS, ...(options?.additionalPlugins ?? [])],
    plugins: DOCUMENT_HEADLESS_PLUGINS,
  });

const exportSnapshot = (
  editor: ReturnType<typeof createHeadlessEditor>,
  litexml = false,
): AgentDocumentEditorSnapshot => {
  const snapshot = editor.export({ litexml });

  return {
    content: snapshot.markdown,
    editorData: snapshot.editorData as SerializedEditorState<SerializedLexicalNode>,
    litexml: snapshot.litexml,
  };
};

const hydrateMarkdownOrEmptyState = (
  editor: ReturnType<typeof createHeadlessEditor>,
  content: string,
  options?: { keepId?: boolean },
) => {
  if (content.trim().length === 0) {
    editor.hydrateEditorData(
      EMPTY_EDITOR_STATE as unknown as SerializedEditorState<SerializedLexicalNode>,
      options,
    );
    return;
  }

  editor.hydrateMarkdown(content, options);
};

const createEditorWithState = (
  createEditor: typeof createHeadlessEditor,
  { editorData, fallbackContent = '' }: LoadEditorStateParams,
) => {
  let editor = createEditor();

  if (isValidEditorData(editorData)) {
    try {
      editor.hydrateEditorData(
        editorData as unknown as SerializedEditorState<SerializedLexicalNode>,
        {
          keepId: true,
        },
      );

      const hydratedContent = editor.export().markdown;
      if (fallbackContent.trim().length === 0 || hydratedContent.trim().length > 0) {
        return { editor, recoveredFromMarkdown: false };
      }
    } catch (error) {
      console.error('[AgentDocumentsService] Failed to hydrate editorData:', error);
    }

    // Some editor schema/version mismatches fail without throwing and leave the
    // editor at an empty root. Recreate the editor before hydrating Markdown so
    // no partially parsed Lexical state can leak into the fallback snapshot.
    editor.destroy();
    editor = createEditor();
  }

  hydrateMarkdownOrEmptyState(editor, fallbackContent, { keepId: true });
  // Node ids minted from Markdown differ on every parse, so any snapshot that
  // exposes them must be persisted — including editorData in a non-Lexical shape
  // (older `lh doc` builds wrote `{ type: 'doc', content }`) or none at all.
  return {
    editor,
    recoveredFromMarkdown: isValidEditorData(editorData) || fallbackContent.trim().length > 0,
  };
};

/** Markdown → editor snapshot. */
export const markdownToEditorSnapshot = (content: string): AgentDocumentEditorSnapshot => {
  const editor = createDocumentHeadlessEditor();

  try {
    hydrateMarkdownOrEmptyState(editor, content);
    return exportSnapshot(editor);
  } finally {
    editor.destroy();
  }
};

/** Stored editor data (or the Markdown it falls back to) → Markdown, and LiteXML on request. */
export const editorDataToSnapshot = (
  params: ExportEditorDataSnapshotParams,
): AgentDocumentEditorSnapshot => {
  const { editor, recoveredFromMarkdown } = createEditorWithState(
    createDocumentHeadlessEditor,
    params,
  );

  try {
    const snapshot = exportSnapshot(editor, params.litexml);

    return recoveredFromMarkdown ? { ...snapshot, recoveredFromMarkdown: true } : snapshot;
  } finally {
    editor.destroy();
  }
};

/** Applies a batch of LiteXML node edits, all or nothing. */
export const applyLiteXMLToEditorData = async ({
  editorData,
  fallbackContent,
  operations,
}: ApplyLiteXMLOperationsParams): Promise<AgentDocumentEditSnapshot> => {
  const { editor } = createEditorWithState(createDocumentHeadlessEditor, {
    editorData,
    fallbackContent,
  });

  try {
    const beforeSnapshot = exportSnapshot(editor, true);
    const beforeLiteXML = beforeSnapshot.litexml ?? '';
    const beforeDocument = indexLiteXMLDocument(beforeLiteXML);
    let current = beforeSnapshot;

    // Apply in array order, one operation at a time, so every operation is
    // checked on its own: an unknown id or an operation the editor silently
    // drops fails the whole batch instead of being counted as applied.
    // Resolve quote anchors against the initial document before planning so
    // inserts sharing a target (e.g. a quote and a canonical id) merge and
    // preserve order, and `affectsAnchor` recognizes mutations to that anchor.
    for (const step of planLiteXMLEditSteps(
      operations.map((operation) =>
        anchorInsertByText(repairOperation(operation), beforeLiteXML, beforeDocument.ids),
      ),
      beforeDocument,
    )) {
      const label = describeLiteXMLEditStep(step, operations.length);
      const document = indexLiteXMLDocument(current.litexml ?? '');
      const operation = anchorInsertByText(step.operation, current.litexml ?? '', document.ids);

      const malformed = 'litexml' in operation && findMalformedLiteXML(operation.litexml);
      if (malformed) {
        throw new AgentDocumentEditRejectedError(
          `${label} failed: ${malformed}. No operations were saved; fix the litexml and retry the whole batch.`,
        );
      }

      const problem = findLiteXMLEditStepProblem(operation, document);
      if (problem) {
        const quoted = describeQuotedIds(
          getReferencedIds(operation).filter((id) => !id || !document.ids.has(id)),
          current.litexml ?? '',
        );
        throw new AgentDocumentEditRejectedError(
          quoted
            ? `${label} failed: ${problem}: ${quoted}. No operations were saved; retry the whole batch with that id.`
            : `${label} failed: ${problem}. ${NOTHING_SAVED_HINT}`,
        );
      }

      await editor.applyLiteXML(
        toHeadlessLiteXMLOperation(operation, canApplyAsReviewDiff(operation, document)),
      );
      const next = exportSnapshot(editor, true);

      if (
        next.litexml === current.litexml &&
        JSON.stringify(next.editorData) === JSON.stringify(current.editorData)
      ) {
        throw new AgentDocumentEditRejectedError(
          `${label} did not change the document; the editor rejected it. ${NOTHING_SAVED_HINT}`,
        );
      }

      current = next;
    }

    const snapshot = current;

    if (fallbackContent?.trim().length && snapshot.content.trim().length === 0) {
      throw new Error('Agent document node edit unexpectedly produced empty content');
    }

    return { ...snapshot, previousEditorData: beforeSnapshot.editorData };
  } finally {
    editor.destroy();
  }
};

/** One conversion, as it crosses the thread boundary. */
export type HeadlessEditorJob =
  | { kind: 'applyLiteXML'; params: ApplyLiteXMLOperationsParams }
  | { kind: 'editorDataToSnapshot'; params: ExportEditorDataSnapshotParams }
  | { content: string; kind: 'markdownToSnapshot' };

export interface HeadlessEditorJobResults {
  applyLiteXML: AgentDocumentEditSnapshot;
  editorDataToSnapshot: AgentDocumentEditorSnapshot;
  markdownToSnapshot: AgentDocumentEditorSnapshot;
}

export type HeadlessEditorJobResult<K extends HeadlessEditorJob['kind']> =
  HeadlessEditorJobResults[K];

/**
 * Runs one job in this thread. Not serialized: the caller owns the process-global editor state
 * (the worker runs one job at a time; the request thread holds `withHeadlessEditorLock`).
 */
export const runHeadlessEditorJob = async (
  job: HeadlessEditorJob,
): Promise<HeadlessEditorJobResults[HeadlessEditorJob['kind']]> => {
  switch (job.kind) {
    case 'markdownToSnapshot': {
      return markdownToEditorSnapshot(job.content);
    }
    case 'editorDataToSnapshot': {
      return editorDataToSnapshot(job.params);
    }
    case 'applyLiteXML': {
      return applyLiteXMLToEditorData(job.params);
    }
  }
};
