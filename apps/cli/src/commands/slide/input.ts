import fs from 'node:fs';
import { text as readStream } from 'node:stream/consumers';

import { InvalidArgumentError } from 'commander';

import type { SlideEdit } from '../../api/slide';

/** The deck's file id, also out of its link. */
export const parseDeckId = (value: string): string => {
  const id = /\bfile_[\w-]+/.exec(value)?.[0];
  if (!id) throw new InvalidArgumentError('Expected a deck id (file_…) or a link to the deck.');
  return id;
};

/** `1-3,5` → [1, 2, 3, 5] */
export const parseSlideNumbers = (value: string): number[] => {
  const numbers = value.split(',').flatMap((part) => {
    const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    const [from, to] = [Number(match?.[1]), Number(match?.[2] ?? match?.[1])];
    if (!match || from < 1 || to < from || to - from >= 200) {
      throw new InvalidArgumentError('Expected slide numbers such as 2 or 1-3,5.');
    }
    return Array.from({ length: to - from + 1 }, (_, index) => from + index);
  });
  return [...new Set(numbers)];
};

export const parseNumber = (value: string): number => {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number)) throw new InvalidArgumentError('Not a number.');
  return number;
};

export const parsePosition = (value: string): number => {
  const number = parseNumber(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new InvalidArgumentError('Counted from 1.');
  }
  return number;
};

/** `--slot title=Hello`, repeated */
export const collectSlot = (value: string, slots: Record<string, string> = {}) => {
  const at = value.indexOf('=');
  if (at < 1) throw new InvalidArgumentError('Expected <name>=<text>.');
  return { ...slots, [value.slice(0, at).trim()]: value.slice(at + 1) };
};

/** A slide is `s256`, an element of it `s256/3`. */
export const isSlideRef = (ref: string) => /^s\d+$/.test(ref);

/** Plain text for a slot, which takes HTML. */
export const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** JSON given inline, as a file, or as - for stdin. */
export const readJson = async (source: string, what: string): Promise<unknown> => {
  const inline = /^\s*[[{]/.test(source);
  const content = inline
    ? source
    : source === '-'
      ? await readStream(process.stdin)
      : await fs.promises.readFile(source, 'utf8').catch((error: Error) => {
          throw new Error(`Could not read ${what}: ${error.message}`, { cause: error });
        });
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`${what} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
};

/** An edit list: the array itself, or an object with `edits`. */
export const toEdits = (value: unknown): SlideEdit[] => {
  const edits = Array.isArray(value) ? value : (value as { edits?: unknown } | null)?.edits;
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error('Expected a JSON array of edits. `lh slide guide` prints what they look like.');
  }
  const wrong = edits.findIndex((edit) => typeof edit?.op !== 'string');
  if (wrong >= 0) throw new Error(`Edit ${wrong + 1} has no "op".`);
  return edits;
};

/** An edit without the options that were not given. */
export const edit = (op: string, fields: Record<string, unknown>): SlideEdit => ({
  op,
  ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
});
