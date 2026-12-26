import { mergeRegister } from '@lexical/utils';
import { type getKernelFromEditor, IMarkdownShortCutService } from '@lobehub/editor';
import {
  $addUpdateTag,
  $getRoot,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  COMMAND_PRIORITY_NORMAL,
  COMPOSITION_START_COMMAND,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  DELETE_CHARACTER_COMMAND,
  DELETE_WORD_COMMAND,
  HISTORY_MERGE_TAG,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  PASTE_COMMAND,
  SELECTION_CHANGE_COMMAND,
} from 'lexical';

import { SELECT_FIRST_INPUT_SLOT_COMMAND } from './command';
import { $isInputSlotNode, $restoreInputSlot, InputSlotNode } from './InputSlotNode';
import {
  $clearSelectedSlotText,
  $deleteAtSlot,
  $expandToEmptySlot,
  $moveToAdjacentSlot,
  $resetSlot,
  $selectFirstSlot,
} from './navigation';
import { formatInputSlot } from './syntax';

type IEditorKernel = ReturnType<typeof getKernelFromEditor>;

export class InputSlotPlugin {
  static pluginName = 'InputSlotPlugin';

  private kernel: IEditorKernel;
  private unregister?: () => void;

  constructor(kernel: IEditorKernel) {
    this.kernel = kernel;
    kernel.registerNodes([InputSlotNode]);
  }

  onInit(editor: LexicalEditor): void {
    this.registerMarkdown();
    this.unregister = mergeRegister(
      // A cancelled IME composition leaves the slot empty instead of deleting it.
      editor.registerNodeTransform(InputSlotNode, (slot) => {
        // A composition that starts over a selected slot begins with it empty.
        if (slot.getTextContent() === '' && !slot.isComposing()) $resetSlot(slot);
        // Bold and the like are not sent with a slot, so do not show them either.
        if (slot.getFormat() !== 0) slot.setFormat(0);
      }),
      // Ahead of every handler that inserts text, the mention and slash menus included.
      editor.registerCommand(
        CONTROLLED_TEXT_INSERTION_COMMAND,
        $clearSelectedSlotText,
        COMMAND_PRIORITY_CRITICAL,
      ),
      editor.registerCommand(PASTE_COMMAND, $clearSelectedSlotText, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(
        COMPOSITION_START_COMMAND,
        $clearSelectedSlotText,
        COMMAND_PRIORITY_CRITICAL,
      ),
      editor.registerCommand(
        SELECT_FIRST_INPUT_SLOT_COMMAND,
        $selectFirstSlot,
        COMMAND_PRIORITY_LOW,
      ),
      // Below the mention/slash menus and AI completion, which own Tab while they show
      // something; above list and code indentation.
      editor.registerCommand(
        KEY_TAB_COMMAND,
        (event) => {
          if (!$moveToAdjacentSlot(event.shiftKey)) return false;
          event.preventDefault();
          return true;
        },
        COMMAND_PRIORITY_NORMAL,
      ),
      editor.registerCommand(
        SELECTION_CHANGE_COMMAND,
        () => {
          $expandToEmptySlot();
          return false;
        },
        COMMAND_PRIORITY_LOW,
      ),
      editor.registerCommand(DELETE_CHARACTER_COMMAND, $deleteAtSlot, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(DELETE_WORD_COMMAND, $deleteAtSlot, COMMAND_PRIORITY_HIGH),
    );
  }

  /**
   * Every loaded document passes here, so templates, drafts, input history and messages
   * opened for editing all get their slots back. Lexical runs no node transform on a
   * document it loads, so a transform would miss them.
   */
  onDocumentChange(): void {
    this.restoreSlots();
    // Loaded from inside a key command (input history: Tab or Enter), the pass above still
    // sees the previous document; the new one is only current once that command ends.
    queueMicrotask(() => this.restoreSlots());
  }

  private restoreSlots(): void {
    this.kernel.getLexicalEditor()?.update(
      () => {
        for (const node of $getRoot().getAllTextNodes()) {
          if ($restoreInputSlot(node)) $addUpdateTag(HISTORY_MERGE_TAG);
        }
      },
      { discrete: true },
    );
  }

  /** An empty slot is sent as `[[hint]]` so the agent sees what is missing. */
  private registerMarkdown(): void {
    this.kernel
      .requireService(IMarkdownShortCutService)
      ?.registerMarkdownWriter(InputSlotNode.getType(), (ctx, node) => {
        if (!$isInputSlotNode(node)) return;
        ctx.appendLine(node.isFilled() ? node.getTextContent() : formatInputSlot(node.getHint()));
      });
  }

  destroy(): void {
    this.unregister?.();
    this.unregister = undefined;
  }
}
