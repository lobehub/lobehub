import type { IEditor } from '@lobehub/editor';
import {
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  type RangeSelection,
  type TextNode,
} from 'lexical';

export const DICTATION_UPDATE_TAG = 'realtime-dictation';

export interface DictationAnchorSnapshot {
  anchor: number;
  prefix: string;
  suffix: string;
}

export interface DictationGestureHandlers {
  /** Escape while dictating: drop everything this dictation typed. */
  onEscape?: () => void;
  /** A click into the text: finish dictating and leave the caret where it landed. */
  onPlaceCaret?: () => void;
}

export interface DictationEditorAdapter {
  begin: (
    onUserEdit: () => void,
    gestures?: DictationGestureHandlers,
  ) => DictationAnchorSnapshot | undefined;
  dispose: () => void;
  finalize: (text: string) => void;
  render: (text: string) => void;
  /** Swap the text of the last finished dictation, only if the user has not touched it. */
  replaceFinalized?: (original: string, next: string) => boolean;
}

const collapseAtFocus = (selection: RangeSelection) => {
  if (selection.isCollapsed()) return selection;

  selection.anchor.set(selection.focus.key, selection.focus.offset, selection.focus.type);
  return selection;
};

/**
 * Keep the caret the user placed. When it sits inside the dictated node, clamp
 * it to the node's new length instead of throwing it to the end.
 */
const restoreUserSelection = (node: TextNode, selection: RangeSelection | undefined) => {
  if (!selection) return false;
  const key = node.getKey();
  const length = node.getTextContentSize();
  for (const point of [selection.anchor, selection.focus]) {
    if (point.key === key) point.set(key, Math.min(point.offset, length), 'text');
  }
  $setSelection(selection);
  return true;
};

const getTextAnchor = (selection: RangeSelection) => {
  const fromStart = selection.clone();
  const root = $getRoot();
  fromStart.anchor.set(root.getKey(), 0, 'element');
  return fromStart.getTextContent().length;
};

/**
 * Owns exactly one segmented Lexical text node while dictation is active.
 * Updating that node leaves the surrounding rich draft and external attachment
 * stores untouched.
 */
export class LexicalDictationEditor implements DictationEditorAdapter {
  readonly #editor: IEditor;
  #active = false;
  #finalizedText?: string;
  #nodeKey?: string;
  #userPlacedCaret = false;
  #savedSelection?: RangeSelection;
  #unregisterRoot?: () => void;
  #unregisterUpdate?: () => void;

  constructor(editor: IEditor) {
    this.#editor = editor;
  }

  begin(
    onUserEdit: () => void,
    gestures: DictationGestureHandlers = {},
  ): DictationAnchorSnapshot | undefined {
    this.dispose();
    this.#finalizedText = undefined;
    this.#userPlacedCaret = false;
    const lexicalEditor = this.#editor.getLexicalEditor();
    if (!lexicalEditor) return;

    let snapshot: DictationAnchorSnapshot | undefined;
    lexicalEditor.update(
      () => {
        let selection = $getSelection();
        if (!$isRangeSelection(selection)) {
          $getRoot().selectEnd();
          selection = $getSelection();
        }
        if (!$isRangeSelection(selection)) return;

        const savedSelection = collapseAtFocus(selection.clone());
        const text = $getRoot().getTextContent();
        const anchor = Math.max(0, Math.min(text.length, getTextAnchor(savedSelection)));
        this.#savedSelection = savedSelection;
        snapshot = { anchor, prefix: text.slice(0, anchor), suffix: text.slice(anchor) };
      },
      { discrete: true, tag: DICTATION_UPDATE_TAG },
    );
    if (!snapshot) return;

    this.#active = true;
    const handleUserEdit = () => {
      if (!this.#active) return;
      this.#active = false;
      onUserEdit();
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (!this.#active || event.button !== 0 || !gestures.onPlaceCaret) return;
      // The browser places the caret after this event; render/finalize keep it.
      this.#userPlacedCaret = true;
      gestures.onPlaceCaret();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!this.#active || event.key !== 'Escape' || event.isComposing || !gestures.onEscape) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      gestures.onEscape();
    };
    this.#unregisterRoot = lexicalEditor.registerRootListener((root, previousRoot) => {
      previousRoot?.removeEventListener('beforeinput', handleUserEdit);
      previousRoot?.removeEventListener('cut', handleUserEdit);
      previousRoot?.removeEventListener('drop', handleUserEdit);
      previousRoot?.removeEventListener('paste', handleUserEdit);
      previousRoot?.removeEventListener('pointerdown', handlePointerDown);
      previousRoot?.removeEventListener('keydown', handleKeyDown, true);
      root?.addEventListener('beforeinput', handleUserEdit);
      root?.addEventListener('cut', handleUserEdit);
      root?.addEventListener('drop', handleUserEdit);
      root?.addEventListener('paste', handleUserEdit);
      root?.addEventListener('pointerdown', handlePointerDown);
      root?.addEventListener('keydown', handleKeyDown, true);
    });
    this.#unregisterUpdate = lexicalEditor.registerUpdateListener(
      ({ dirtyElements, dirtyLeaves, tags }) => {
        if (
          this.#active &&
          !tags.has(DICTATION_UPDATE_TAG) &&
          (dirtyElements.size > 0 || dirtyLeaves.size > 0)
        ) {
          handleUserEdit();
        }
      },
    );

    return snapshot;
  }

  render(text: string) {
    if (!this.#active) return;
    const lexicalEditor = this.#editor.getLexicalEditor();
    if (!lexicalEditor) return;

    lexicalEditor.update(
      () => {
        const existingNode = this.#nodeKey ? $getNodeByKey(this.#nodeKey) : undefined;
        if ($isTextNode(existingNode)) {
          const selection = $getSelection();
          const preservedSelection =
            $isRangeSelection(selection) &&
            selection.anchor.key !== existingNode.getKey() &&
            selection.focus.key !== existingNode.getKey()
              ? selection.clone()
              : undefined;
          const userSelection =
            this.#userPlacedCaret && $isRangeSelection(selection) ? selection.clone() : undefined;
          existingNode.setTextContent(text);
          if (preservedSelection) $setSelection(preservedSelection);
          else if (!restoreUserSelection(existingNode, userSelection)) existingNode.selectEnd();
          return;
        }

        if (!text || !this.#savedSelection) return;
        const userSelection = this.#userPlacedCaret ? $getSelection() : undefined;
        $setSelection(this.#savedSelection.clone());
        const node = $createTextNode(text).setMode('segmented');
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        selection.insertNodes([node]);
        if ($isRangeSelection(userSelection)) $setSelection(userSelection.clone());
        else node.selectEnd();
        this.#nodeKey = node.getKey();
      },
      { discrete: true, tag: DICTATION_UPDATE_TAG },
    );
  }

  finalize(text: string) {
    const lexicalEditor = this.#editor.getLexicalEditor();
    if (lexicalEditor) {
      lexicalEditor.update(
        () => {
          const existingNode = this.#nodeKey ? $getNodeByKey(this.#nodeKey) : undefined;
          if ($isTextNode(existingNode)) {
            const selection = $getSelection();
            const preservedSelection =
              $isRangeSelection(selection) &&
              selection.anchor.key !== existingNode.getKey() &&
              selection.focus.key !== existingNode.getKey()
                ? selection.clone()
                : undefined;
            const userSelection =
              this.#userPlacedCaret && $isRangeSelection(selection) ? selection.clone() : undefined;
            if (text) {
              existingNode.setTextContent(text).setMode('normal');
              if (preservedSelection) $setSelection(preservedSelection);
              else if (!restoreUserSelection(existingNode, userSelection)) existingNode.selectEnd();
            } else {
              existingNode.remove();
              if (preservedSelection) $setSelection(preservedSelection);
            }
            return;
          }

          if (!text || !this.#savedSelection) return;
          $setSelection(this.#savedSelection.clone());
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return;
          const node = $createTextNode(text);
          selection.insertNodes([node]);
          node.selectEnd();
        },
        { discrete: true, tag: DICTATION_UPDATE_TAG },
      );
    }
    this.#finalizedText = text || undefined;
    this.dispose();
  }

  replaceFinalized(original: string, next: string) {
    const lexicalEditor = this.#editor.getLexicalEditor();
    if (this.#finalizedText !== original || !lexicalEditor || this.#active) return false;

    let replaced = false;
    lexicalEditor.update(
      () => {
        // Lexical merges the finished segment into its neighbours, so find it by
        // content. Anything but a single exact occurrence means the user changed
        // it, and their edit wins.
        const matches = $getRoot()
          .getAllTextNodes()
          .filter((node) => node.getTextContent().includes(original));
        if (matches.length !== 1) return;
        const [node] = matches;
        const content = node.getTextContent();
        const start = content.indexOf(original);
        if (content.includes(original, start + 1)) return;

        const selection = $getSelection();
        const caret =
          $isRangeSelection(selection) &&
          selection.isCollapsed() &&
          selection.anchor.key === node.getKey()
            ? selection.anchor.offset
            : undefined;
        node.spliceText(start, original.length, next);
        if (caret !== undefined) {
          const shifted =
            caret <= start
              ? caret
              : caret >= start + original.length
                ? caret + next.length - original.length
                : start + next.length;
          node.select(shifted, shifted);
        }
        replaced = true;
      },
      { discrete: true },
    );
    if (replaced) this.#finalizedText = undefined;
    return replaced;
  }

  dispose() {
    this.#active = false;
    this.#unregisterRoot?.();
    this.#unregisterUpdate?.();
    this.#unregisterRoot = undefined;
    this.#unregisterUpdate = undefined;
    this.#nodeKey = undefined;
    this.#savedSelection = undefined;
  }
}
