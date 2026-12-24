import * as stylex from '@stylexjs/stylex';
import {
  $applyNodeReplacement,
  $getState,
  createState,
  type EditorConfig,
  type LexicalNode,
  type SerializedTextNode,
  type Spread,
  TextNode,
} from 'lexical';

import { styles } from './style';
import { formatInputSlot, INPUT_SLOT_NODE_TYPE, INPUT_SLOT_STATE_KEY } from './syntax';

export type SerializedInputSlotNode = Spread<{ hint: string }, SerializedTextNode>;

/**
 * An editable part of a prompt template. An empty slot holds its own hint as text,
 * so it can be selected and typed over like any other text; it counts as filled
 * once that text differs from the hint.
 */
export class InputSlotNode extends TextNode {
  __hint: string;

  static getType(): string {
    return INPUT_SLOT_NODE_TYPE;
  }

  static clone(node: InputSlotNode): InputSlotNode {
    return new InputSlotNode(node.__hint, node.__text, node.__key);
  }

  static importJSON(serializedNode: SerializedInputSlotNode): InputSlotNode {
    return $createInputSlotNode(serializedNode.hint).updateFromJSON(serializedNode);
  }

  static importDOM(): null {
    return null;
  }

  constructor(hint: string = '', text: string = hint, key?: string) {
    super(text, key);
    this.__hint = hint;
  }

  getHint(): string {
    return this.getLatest().__hint;
  }

  isFilled(): boolean {
    const self = this.getLatest();
    return self.__text !== self.__hint;
  }

  createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config);
    this.applyStyle(element);
    return element;
  }

  updateDOM(prevNode: this, dom: HTMLElement, config: EditorConfig): boolean {
    const replaced = super.updateDOM(prevNode, dom, config);
    if (!replaced) this.applyStyle(dom);
    return replaced;
  }

  private applyStyle(element: HTMLElement) {
    const filled = this.__text !== this.__hint;
    element.className =
      stylex.props(styles.slot, filled ? styles.filled : styles.empty).className ?? '';
    element.dataset.inputSlot = filled ? 'filled' : 'empty';
  }

  exportJSON(): SerializedInputSlotNode {
    return { ...super.exportJSON(), hint: this.getHint() };
  }

  // Typing right beside an empty slot goes to the surrounding text; joined to the
  // hint it would turn the hint into content.
  canInsertTextBefore(): boolean {
    return this.isFilled();
  }

  canInsertTextAfter(): boolean {
    return this.isFilled();
  }
}

export const $createInputSlotNode = (hint: string, text?: string): InputSlotNode =>
  $applyNodeReplacement(new InputSlotNode(hint, text));

export const $isInputSlotNode = (node: LexicalNode | null | undefined): node is InputSlotNode =>
  node instanceof InputSlotNode;

const slotHintState = createState(INPUT_SLOT_STATE_KEY, {
  parse: (value) => (typeof value === 'string' ? value : ''),
});

/** Turns a slot stored as a plain text node (`storeInputSlots`) back into a slot. */
export const $restoreInputSlot = (node: TextNode): InputSlotNode | undefined => {
  if ($isInputSlotNode(node)) return;
  const hint = $getState(node, slotHintState);
  if (!hint) return;

  const text = node.getTextContent();
  const slot = $createInputSlotNode(hint, text === formatInputSlot(hint) ? hint : text);
  slot.setFormat(node.getFormat());
  return node.replace(slot);
};
