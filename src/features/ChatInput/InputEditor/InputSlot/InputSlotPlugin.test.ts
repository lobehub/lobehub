import { $createListItemNode, $createListNode } from '@lexical/list';
import type { IEditor } from '@lobehub/editor';
import { CommonPlugin, Kernel, ListPlugin, MarkdownPlugin } from '@lobehub/editor';
import {
  $createTextNode,
  $getRoot,
  $getSelection,
  $isTextNode,
  COMMAND_PRIORITY_LOW,
  COMPOSITION_START_COMMAND,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  createEditor,
  DELETE_CHARACTER_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  PASTE_COMMAND,
  SELECTION_CHANGE_COMMAND,
} from 'lexical';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getInputHistory } from '../../inputHistoryStorage';
import { createStore } from '../../store';
import { $isInputSlotNode } from './InputSlotNode';
import { InputSlotPlugin } from './InputSlotPlugin';

const TEMPLATE = '审一下 [[仓库地址]] 的源码，对 [[域名]] 做评估';

const createComposer = ({ lists = false } = {}) => {
  const kernel = new Kernel();
  kernel.registerPlugins([
    CommonPlugin,
    MarkdownPlugin,
    ...(lists ? [ListPlugin] : []),
    InputSlotPlugin,
  ]);
  kernel.initNodeEditor();
  const lexical = kernel.getLexicalEditor()!;
  const sent: { editorData?: Record<string, any>; markdown: string }[] = [];
  const store = createStore({
    agentId: 'agent-1',
    editor: kernel as unknown as IEditor,
    onSend: ({ getEditorData, getMarkdownContent }) => {
      sent.push({ editorData: getEditorData(), markdown: getMarkdownContent() });
    },
  });
  return { kernel, lexical, sent, store };
};

const update = (editor: LexicalEditor, fn: () => void) => editor.update(fn, { discrete: true });

// Typed text reaches the editor as this command, as from a beforeinput event.
const type = (editor: LexicalEditor, text: string) =>
  update(editor, () => {
    editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, text);
  });

const paste = (editor: LexicalEditor, text: string) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  const event = new ClipboardEvent('paste', { cancelable: true, clipboardData });
  update(editor, () => {
    editor.dispatchCommand(PASTE_COMMAND, event);
  });
};

const pressTab = (editor: LexicalEditor, shiftKey = false) => {
  const event = new KeyboardEvent('keydown', { cancelable: true, key: 'Tab', shiftKey });
  update(editor, () => {
    editor.dispatchCommand(KEY_TAB_COMMAND, event);
  });
  return event;
};

const selectedText = (editor: LexicalEditor) =>
  editor.read(() => $getSelection()?.getTextContent());

const slotTexts = (editor: LexicalEditor) =>
  editor.read(() =>
    $getRoot()
      .getAllTextNodes()
      .filter($isInputSlotNode)
      .map((slot) => slot.getTextContent()),
  );

const putCaret = (editor: LexicalEditor, nodeText: string, start: number, end = start) =>
  update(editor, () => {
    const node = $getRoot()
      .getAllTextNodes()
      .find((item) => item.getTextContent() === nodeText);
    if (!$isTextNode(node)) throw new Error(`Missing text node ${nodeText}`);
    node.select(start, end);
  });

describe('InputSlotPlugin', () => {
  beforeEach(() => localStorage.clear());

  describe('filling a template', () => {
    it('selects the first slot, and typing replaces the hint', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      expect(selectedText(lexical)).toBe('仓库地址');

      type(lexical, 'lobehub/lobehub');
      expect(slotTexts(lexical)).toEqual(['lobehub/lobehub', '域名']);
    });

    it('starts an IME composition over the hint inside the slot', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      update(lexical, () => {
        lexical.dispatchCommand(
          COMPOSITION_START_COMMAND,
          new CompositionEvent('compositionstart'),
        );
      });
      expect(lexical.read(() => $getRoot().getAllTextNodes().filter($isInputSlotNode).length)).toBe(
        2,
      );
    });

    it('pastes over the hint into the slot', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      paste(lexical, 'lobehub/lobehub');
      expect(slotTexts(lexical)).toEqual(['lobehub/lobehub', '域名']);
    });

    it('writes a template without slots as plain text', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate('先帮我在本地起一个靶场');
      expect(slotTexts(lexical)).toEqual([]);
      expect(store.getState().getMarkdownContent()).toBe('先帮我在本地起一个靶场');
    });

    it('leaves [[ ]] the user writes as text', () => {
      const { lexical, store } = createComposer();
      store.getState().setDocument('text', 'if [[ -f x ]]; then');
      expect(slotTexts(lexical)).toEqual([]);
      expect(store.getState().getMarkdownContent()).toBe('if [[ -f x ]]; then');
    });
  });

  describe('sending', () => {
    it('sends filled slots as their content and empty slots as [[hint]]', () => {
      const { lexical, sent, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      type(lexical, 'lobehub/lobehub');
      store.getState().handleSendButton();

      expect(sent[0].markdown).toBe('审一下 lobehub/lobehub 的源码，对 [[域名]] 做评估');
      expect(getInputHistory({ agentId: 'agent-1' })[0].markdown).toBe(sent[0].markdown);
    });

    it('stores a document that an editor without the slot node reads as the sent text', () => {
      const { sent, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      store.getState().handleSendButton();

      const other = createEditor({
        onError: (error) => {
          throw error;
        },
      });
      const state = other.parseEditorState(sent[0].editorData as any);
      expect(state.read(() => $getRoot().getTextContent())).toBe(TEMPLATE);
    });

    it('shows no formatting on a slot, as none is sent', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate('审一下 [[仓库地址]]');
      type(lexical, 'lobehub');
      update(lexical, () => {
        const selection = $getRoot().select(0, $getRoot().getChildrenSize());
        selection.formatText('bold');
      });
      const bold = lexical.read(() =>
        $getRoot()
          .getAllTextNodes()
          .map((node) => node.hasFormat('bold')),
      );
      expect(bold).toEqual([true, false]);
    });

    it('restores the slots of a stored document', () => {
      const { lexical, sent, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      type(lexical, 'lobehub/lobehub');
      store.getState().handleSendButton();

      const reopened = createComposer();
      reopened.store.getState().setJSONState(sent[0].editorData);
      expect(slotTexts(reopened.lexical)).toEqual(['lobehub/lobehub', '域名']);
      expect(reopened.store.getState().getMarkdownContent()).toBe(sent[0].markdown);
    });
  });

  describe('input history', () => {
    // Confirming an entry loads it while the key command is still being handled.
    it('restores the slots of an entry recalled with a key', async () => {
      const { lexical, sent, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      type(lexical, 'lobehub/lobehub');
      store.getState().handleSendButton();
      const [entry] = getInputHistory({ agentId: 'agent-1' });

      const recalled = createComposer();
      update(recalled.lexical, () => {
        recalled.kernel.setDocument('json', entry.json, { keepHistory: true });
      });
      await Promise.resolve();

      expect(slotTexts(recalled.lexical)).toEqual(['lobehub/lobehub', '域名']);
      expect(recalled.store.getState().getMarkdownContent()).toBe(sent[0].markdown);
    });
  });

  describe('Tab', () => {
    it('moves through the slots and back', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      type(lexical, 'lobehub');

      expect(pressTab(lexical).defaultPrevented).toBe(true);
      expect(selectedText(lexical)).toBe('域名');
      pressTab(lexical, true);
      expect(selectedText(lexical)).toBe('lobehub');
      // Nothing before the first slot: stay there.
      expect(pressTab(lexical, true).defaultPrevented).toBe(true);
      expect(selectedText(lexical)).toBe('lobehub');
    });

    it('goes on after the text from the last slot, then keeps its usual meaning', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate('审一下 [[仓库地址]] 的源码');
      type(lexical, 'lobehub');
      pressTab(lexical);
      type(lexical, '！');
      expect(store.getState().getMarkdownContent()).toBe('审一下 lobehub 的源码！');
      expect(pressTab(lexical).defaultPrevented).toBe(false);
      pressTab(lexical, true);
      expect(selectedText(lexical)).toBe('lobehub');
    });

    it('goes back to an empty slot from the end of the text', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      type(lexical, 'lobehub');
      pressTab(lexical);
      pressTab(lexical);
      expect(selectedText(lexical)).toBe('');
      expect(pressTab(lexical).defaultPrevented).toBe(true);
      expect(selectedText(lexical)).toBe('域名');
    });

    it('reaches a slot from the text around it', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      putCaret(lexical, ' 的源码，对 ', 2);
      pressTab(lexical);
      expect(selectedText(lexical)).toBe('域名');
      putCaret(lexical, ' 的源码，对 ', 2);
      pressTab(lexical, true);
      expect(selectedText(lexical)).toBe('仓库地址');
    });

    it('reaches an empty slot the text ends with', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate('修这个报错 [[报错内容]]');
      for (const shiftKey of [false, true]) {
        update(lexical, () => {
          $getRoot().selectEnd();
        });
        expect(selectedText(lexical)).toBe('');
        pressTab(lexical, shiftKey);
        expect(selectedText(lexical)).toBe('报错内容');
      }
    });

    it('leaves Tab to a list written below the template', () => {
      const { lexical, store } = createComposer({ lists: true });
      store.getState().setTemplate(TEMPLATE);
      update(lexical, () => {
        const item = $createListItemNode().append($createTextNode('其他要求'));
        $getRoot().append($createListNode('bullet').append(item));
        item.selectStart();
      });
      const listTab = vi.fn(() => true);
      lexical.registerCommand(KEY_TAB_COMMAND, listTab, COMMAND_PRIORITY_LOW);

      pressTab(lexical);
      pressTab(lexical, true);
      expect(listTab).toHaveBeenCalledTimes(2);
    });

    it('is untouched without slots', () => {
      const { lexical, store } = createComposer();
      store.getState().setDocument('text', 'plain');
      putCaret(lexical, 'plain', 2);
      expect(pressTab(lexical).defaultPrevented).toBe(false);
    });
  });

  describe('editing an empty slot', () => {
    it('selects the whole hint when the caret lands inside it', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      putCaret(lexical, '域名', 1);
      update(lexical, () => {
        lexical.dispatchCommand(SELECTION_CHANGE_COMMAND, undefined);
      });
      expect(selectedText(lexical)).toBe('域名');
    });

    it('keeps text typed beside it out of the slot', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate('[[域名]]');
      putCaret(lexical, '域名', 2);
      type(lexical, ' 的资产');
      expect(slotTexts(lexical)).toEqual(['域名']);
      expect(store.getState().getMarkdownContent()).toBe('[[域名]] 的资产');
    });

    it('deletes it as a whole', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      putCaret(lexical, '域名', 2);
      update(lexical, () => {
        lexical.dispatchCommand(DELETE_CHARACTER_COMMAND, true);
      });
      expect(store.getState().getMarkdownContent()).toBe('审一下 [[仓库地址]] 的源码，对  做评估');
    });

    it('shows the hint again when its content is cleared', () => {
      const { lexical, store } = createComposer();
      store.getState().setTemplate(TEMPLATE);
      type(lexical, 'a');
      update(lexical, () => {
        lexical.dispatchCommand(DELETE_CHARACTER_COMMAND, true);
      });
      expect(slotTexts(lexical)).toEqual(['仓库地址', '域名']);
      expect(selectedText(lexical)).toBe('仓库地址');
    });
  });
});
