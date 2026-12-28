import {
  $addUpdateTag,
  $createLineBreakNode,
  $getRoot,
  HISTORY_MERGE_TAG,
  type LexicalEditor,
  TextNode,
} from 'lexical';

/** Code keeps its text as written; the code nodes own their line structure. */
const CODE_NODE_TYPES = new Set(['code', 'codeInline']);

/** Splits the text at each line feed and puts a real line break there; says whether it had any. */
const $breakAtLineFeeds = (node: TextNode): boolean => {
  const text = node.getTextContent();
  if (!text.includes('\n') || node.getType() !== 'text' || !node.isSimpleText()) return false;
  if (CODE_NODE_TYPES.has(node.getParent()?.getType() ?? '')) return false;

  const offsets = [...text.matchAll(/\n/g)].flatMap(({ index }) => [index, index + 1]);
  for (const part of node.splitText(...offsets)) {
    if (part.getTextContent() === '\n') part.replace($createLineBreakNode());
  }
  return true;
};

export interface LineFeedPluginOptions {
  /**
   * Also mend a document as it loads, e.g. a restored draft. For message editors only: a page or an
   * agent profile saves what changes, so opening one would write it back.
   */
  mendLoadedDocument?: boolean;
}

/**
 * Text put in at one go by a voice input or text expansion tool keeps its line feeds inside the
 * text node, where typing and pasting make line breaks. A line feed that ends the text is not drawn
 * until an input method starts composing: Lexical then adds a zero-width space after it, which opens
 * a line of its own. The input grew a line and shrank back with every word typed in Chinese.
 */
export class LineFeedPlugin {
  static pluginName = 'LineFeedPlugin';

  private editor?: LexicalEditor;
  private options?: LineFeedPluginOptions;
  private unregister?: () => void;

  constructor(_kernel: unknown, options?: LineFeedPluginOptions) {
    this.options = options;
  }

  onInit(editor: LexicalEditor): void {
    this.editor = editor;
    this.unregister = editor.registerNodeTransform(TextNode, (node) => {
      // Splitting the text an input method is writing to would end its composition.
      if (!editor.isComposing()) $breakAtLineFeeds(node);
    });
  }

  /** Lexical runs no transform on a document it loads, so its text is read here. */
  onDocumentChange(): void {
    if (!this.options?.mendLoadedDocument) return;
    this.mendDocument();
    // Loaded from inside another update, the new document is only current once that update ends.
    queueMicrotask(() => this.mendDocument());
  }

  destroy(): void {
    this.unregister?.();
    this.editor = undefined;
  }

  private mendDocument(): void {
    this.editor?.update(
      () => {
        for (const node of $getRoot().getAllTextNodes()) {
          if ($breakAtLineFeeds(node)) $addUpdateTag(HISTORY_MERGE_TAG);
        }
      },
      { discrete: true },
    );
  }
}
