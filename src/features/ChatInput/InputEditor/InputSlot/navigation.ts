import {
  $getRoot,
  $getSelection,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  type ElementNode,
  type LexicalNode,
  type PointType,
  type RangeSelection,
} from 'lexical';

import { $isInputSlotNode, type InputSlotNode } from './InputSlotNode';

const $collectSlots = (parent: ElementNode, slots: InputSlotNode[] = []): InputSlotNode[] => {
  for (const child of parent.getChildren()) {
    if ($isInputSlotNode(child)) slots.push(child);
    else if ($isElementNode(child)) $collectSlots(child, slots);
  }
  return slots;
};

export const $selectSlot = (slot: InputSlotNode) => slot.select(0, slot.getTextContentSize());

export const $selectFirstSlot = (): boolean => {
  const [first] = $collectSlots($getRoot());
  if (!first) return false;
  $selectSlot(first);
  return true;
};

/** The slot both ends of the selection sit in. */
export const $getSelectedSlot = (selection: RangeSelection): InputSlotNode | undefined => {
  if (selection.anchor.key !== selection.focus.key) return;
  const node = selection.anchor.getNode();
  return $isInputSlotNode(node) ? node : undefined;
};

/**
 * Keeps an empty slot atomic: a caret or partial selection inside its hint grows to
 * the whole hint, so typing replaces the hint instead of editing it. A caret on
 * either edge stays, to type beside the slot.
 */
export const $expandToEmptySlot = (): boolean => {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  const slot = $getSelectedSlot(selection);
  if (!slot || slot.isFilled()) return false;

  const size = slot.getTextContentSize();
  const start = Math.min(selection.anchor.offset, selection.focus.offset);
  const end = Math.max(selection.anchor.offset, selection.focus.offset);
  const caretOnEdge = start === end && (start === 0 || start === size);
  if (caretOnEdge || (start === 0 && end === size)) return false;

  $selectSlot(slot);
  return true;
};

/** The leaf a point touches on the side the user is moving to. */
const $getNodeAtPoint = (point: PointType, backward: boolean): LexicalNode => {
  const node = point.getNode();
  if (!$isElementNode(node)) return node;
  const child = node.getChildAtIndex(backward ? point.offset - 1 : point.offset);
  if (!child) return node;
  if (!$isElementNode(child)) return child;
  return (backward ? child.getLastDescendant() : child.getFirstDescendant()) ?? child;
};

/**
 * Moves between slots in document order.
 *
 * Returns:
 * - `false` when the caret is outside every slot, and either in a list or another
 *   structured block, or with no slot ahead and none left empty. Tab then keeps its
 *   usual meaning (indent the list, insert a tab).
 */
export const $moveToAdjacentSlot = (backward: boolean): boolean => {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  const slots = $collectSlots($getRoot());
  if (slots.length === 0) return false;

  const selected = $getSelectedSlot(selection);
  // A caret on the edge of an empty slot is beside it: the slot is still to be reached.
  const current =
    selected && (selected.isFilled() || !selection.isCollapsed()) ? selected : undefined;
  const from = $getNodeAtPoint(selection.focus, backward);
  if (!current && !$isParagraphNode(from.getTopLevelElement())) return false;

  // A slot next to a caret that is not in it is the first one to reach.
  const reachable = (slot: InputSlotNode) => !current && slot.is(from);
  const ahead = backward
    ? slots.findLast((slot) => reachable(slot) || slot.isBefore(from))
    : slots.find((slot) => reachable(slot) || from.isBefore(slot));
  // A restored draft or history entry opens with the caret after the text: Tab goes back
  // to what is still missing.
  const target = ahead ?? (current ? undefined : slots.find((slot) => !slot.isFilled()));

  if (target) {
    $selectSlot(target);
    return true;
  }
  if (!current) return false;

  // Leaving the last slot goes on after the text; the first slot has nothing before it.
  if (!backward) $getRoot().selectEnd();
  return true;
};

/**
 * Removes the selected text of a slot while keeping the slot, so text typed, pasted or
 * composed next goes into it. Lexical replaces a selection by first removing it, and a
 * text node whose whole text is removed goes with it.
 */
export const $clearSelectedSlotText = (): boolean => {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return false;
  const slot = $getSelectedSlot(selection);
  if (!slot) return false;

  const start = Math.min(selection.anchor.offset, selection.focus.offset);
  const end = Math.max(selection.anchor.offset, selection.focus.offset);
  slot.spliceText(start, end - start, '', true);
  return false;
};

/** Shows the hint again and selects it. */
export const $resetSlot = (slot: InputSlotNode) => {
  $selectSlot(slot.setTextContent(slot.getHint()));
};

/**
 * Prepares or handles a delete at a slot.
 *
 * Returns:
 * - `true` when the delete is done: clearing a filled slot brings its hint back.
 * - `false` to let the editor delete. With the caret beside an empty slot the slot is
 *   selected by then, so it goes as a whole instead of losing one character.
 */
export const $deleteAtSlot = (backward: boolean): boolean => {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  const slot = $getSelectedSlot(selection);
  if (!slot) return false;

  const text = slot.getTextContent();
  const { anchor, focus } = selection;
  const deletesFromEdge = selection.isCollapsed() && anchor.offset === (backward ? text.length : 0);

  if (!slot.isFilled()) {
    if (deletesFromEdge) $selectSlot(slot);
    return false;
  }

  const clearsSlot = selection.isCollapsed()
    ? deletesFromEdge && Array.from(text).length === 1
    : Math.abs(anchor.offset - focus.offset) === text.length;
  if (!clearsSlot) return false;

  $resetSlot(slot);
  return true;
};
