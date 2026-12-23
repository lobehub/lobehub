import type { DeckSnapshot } from '@betteroffice/pptx';

import {
  findShape,
  findSlide,
  isTable,
  shapeRect,
  shapeText,
  slideText,
  tableCells,
  toPoints,
} from './refs';
import type { SlideEdit } from './types';

const MAX_PLAIN_LENGTH = 80;

/** Long text is stored as its length and an FNV-1a hash, not a second copy. */
const digest = (text: string): string => {
  if (text.length <= MAX_PLAIN_LENGTH) return text;
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01_00_01_93);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
};

/** The text an edit replaces: one cell for a table, else the whole element. */
const editedText = (deck: DeckSnapshot, edit: SlideEdit): string | undefined => {
  const target = edit.shape && findShape(deck, edit.shape);
  if (!target) return;
  if (isTable(target.shape) && edit.row && edit.column) {
    return tableCells(target.shape)[edit.row - 1]?.[edit.column - 1];
  }
  return shapeText(target.shape);
};

/**
 * What an edit relies on in the current deck, or undefined when nothing can be
 * overwritten: additions, moves of a slide, and `replaceText`, whose `find`
 * already has to match.
 */
export const readExpectation = (deck: DeckSnapshot, edit: SlideEdit): string | undefined => {
  switch (edit.op) {
    case 'setText': {
      const text = editedText(deck, edit);
      return text === undefined ? undefined : digest(text);
    }
    case 'deleteShape':
    case 'insertRow':
    case 'deleteRow':
    case 'insertColumn':
    case 'deleteColumn': {
      const target = edit.shape && findShape(deck, edit.shape);
      return target ? digest(shapeText(target.shape)) : undefined;
    }
    case 'formatText': {
      const text = edit.find ? undefined : editedText(deck, edit);
      return text === undefined ? undefined : digest(text);
    }
    case 'moveShape': {
      const target = edit.shape && findShape(deck, edit.shape);
      if (!target) return;
      const { height, width, x, y } = shapeRect(target.shape);
      return [x, y, width, height].map(toPoints).join(',');
    }
    case 'fillShape': {
      const target = edit.shape && findShape(deck, edit.shape);
      return target ? JSON.stringify(target.shape.fill ?? null) : undefined;
    }
    case 'strokeShape': {
      const target = edit.shape && findShape(deck, edit.shape);
      return target ? JSON.stringify(target.shape.outline ?? null) : undefined;
    }
    case 'adjustShape': {
      const target = edit.shape && findShape(deck, edit.shape);
      return target ? JSON.stringify(target.shape.adjustValues) : undefined;
    }
    case 'setLayout': {
      const target = edit.slide && findSlide(deck, edit.slide);
      return target ? (target.slide.layoutPartPath ?? '') : undefined;
    }
    case 'deleteSlide': {
      const target = edit.slide && findSlide(deck, edit.slide);
      return target ? digest(slideText(target.slide)) : undefined;
    }
    case 'setNotes': {
      const target = edit.slide && findSlide(deck, edit.slide);
      return target ? digest(target.slide.notes ?? '') : undefined;
    }
    case 'setBackground': {
      const target = edit.slide && findSlide(deck, edit.slide);
      return target ? JSON.stringify(target.slide.background ?? null) : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/** Stamp every edit with the state it was written against. */
export const withExpectations = (deck: DeckSnapshot, edits: SlideEdit[]): SlideEdit[] =>
  edits.map(({ expect: _ignored, ...edit }) => {
    const expect = readExpectation(deck, edit);
    return expect === undefined ? edit : { ...edit, expect };
  });
