import { createCommand } from 'lexical';

/** Selects the first slot of the document, ready to be typed over. */
export const SELECT_FIRST_INPUT_SLOT_COMMAND = createCommand<void>(
  'SELECT_FIRST_INPUT_SLOT_COMMAND',
);
