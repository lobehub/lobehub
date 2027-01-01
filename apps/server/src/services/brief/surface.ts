import { A2uiApiName, A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import type { BriefMetadata, BriefType } from '@lobechat/types';
import type { A2uiSurfaceRecord } from '@lobehub/a2ui';
import { toSurfaceRecords } from '@lobehub/a2ui/records';

import type { MessageModel } from '@/database/models/message';

/**
 * A card on a brief is read in lists (`listNewsByDay` returns up to 50 briefs), so it stays well
 * under the 64 KB one Channel card may take.
 */
export const BRIEF_SURFACE_MAX_BYTES = 16 * 1024;

/**
 * Components that ask for input. A brief has no conversation behind it to take the answer, so a
 * card on one only shows things.
 */
const INPUT_COMPONENTS = new Set([
  'Button',
  'ButtonGroup',
  'CheckBox',
  'ChipSelect',
  'ChoicePicker',
  'Combobox',
  'DatePicker',
  'DateTimeInput',
  'FollowUp',
  'Form',
  'Radio',
  'RadioGroup',
  'SegmentedControl',
  'Select',
  'Slider',
  'Switch',
  'TextArea',
  'TextField',
]);

/** What a task run is told when the brief written after it can carry the card it draws. */
export const BRIEF_CARD_INSTRUCTION = `When this run finishes, the user gets a short brief of it, often read on a phone: a title, a summary, and one card if you drew one. When the result reads better as a picture than as text, draw it with lobe-a2ui renderUI before your final answer:
- One card with one point: a trend as one line chart, progress as one set of steps (Timeline), or one number (Stat) with bars. It must be readable at phone width, about 340 px.
- Do not repeat the title of the brief in the card; it is shown right above it.
- The card only shows things: no buttons, forms, inputs or follow-ups. Links are fine.
- Use only figures you were given or measured in this run, and write its labels in the language of your answer.
Draw nothing when there is nothing new or nothing to picture, and do not mention the card in your answer.`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a component's props hold an action that sends an event back to the Agent. */
const sendsEvent = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(sendsEvent);
  if (!isRecord(value)) return false;
  if (isRecord(value.event) && typeof value.event.name === 'string') return true;
  return Object.values(value).some(sendsEvent);
};

const displayOnlyErrors = (surface: A2uiSurfaceRecord): string[] =>
  surface.operations
    .flatMap(({ updateComponents: update }) =>
      isRecord(update) && Array.isArray(update.components)
        ? update.components.filter(isRecord)
        : [],
    )
    .flatMap((component) => {
      const label = `${String(component.component)} (${String(component.id)})`;
      if (INPUT_COMPONENTS.has(String(component.component)))
        return [`A brief card only shows things: remove ${label}`];
      return sendsEvent(component)
        ? [`A brief card only shows things: remove the event action of ${label}`]
        : [];
    });

export type BriefSurfaceResult =
  { errors: string[]; ok: false } | { ok: true; surface: A2uiSurfaceRecord };

/**
 * Checks the A2UI messages of a brief's card: the same validation a Channel card passes, then what
 * a brief asks on top (display only, {@link BRIEF_SURFACE_MAX_BYTES}).
 */
export const validateBriefSurface = async (operations: unknown): Promise<BriefSurfaceResult> => {
  // The validator bundles the whole catalog; load it only when a brief has a card.
  const { validateSurface } = await import('@lobehub/a2ui/validate');
  const result = validateSurface(operations);
  if (!result.ok) return { errors: result.errors, ok: false };

  const errors = displayOnlyErrors(result.record);
  if (Buffer.byteLength(JSON.stringify(result.record)) > BRIEF_SURFACE_MAX_BYTES)
    errors.push(`A brief card must stay under ${BRIEF_SURFACE_MAX_BYTES / 1024} KB`);
  return errors.length > 0
    ? { errors: [...new Set(errors)], ok: false }
    : { ok: true, surface: result.record };
};

interface RunCard {
  operationId: string;
  /** The card to take; the one drawn last when left out. */
  surfaceId?: string;
  topicId: string;
}

/** The latest drawing of a card this run drew with `lobe-a2ui.renderUI`, checked for a brief. */
export const readRunBriefSurface = async (
  messages: Pick<MessageModel, 'listToolStatesByOperationId'>,
  { operationId, surfaceId, topicId }: RunCard,
): Promise<BriefSurfaceResult | undefined> => {
  const states = await messages.listToolStatesByOperationId({
    apiName: A2uiApiName.renderUI,
    identifier: A2uiIdentifier,
    operationId,
    topicId,
  });
  const drawn = toSurfaceRecords(
    states.map((state) => (isRecord(state) ? state.surface : undefined)),
  ).findLast((surface) => !surfaceId || surface.surfaceId === surfaceId);
  return drawn && validateBriefSurface(drawn.operations);
};

/**
 * {@link readRunBriefSurface} for a brief written after the run, when nobody is left to fix the
 * card: one that cannot be used is left out, and the brief goes out without it.
 */
export const findRunBriefSurface = async (
  messages: Pick<MessageModel, 'listToolStatesByOperationId'>,
  run: RunCard,
): Promise<A2uiSurfaceRecord | undefined> => {
  try {
    const result = await readRunBriefSurface(messages, run);
    if (result?.ok) return result.surface;
    if (result) console.warn('[brief] card of %s left out: %o', run.operationId, result.errors);
  } catch (error) {
    console.warn('[brief] reading the card of %s failed: %o', run.operationId, error);
  }
};

/** Only a report can have nothing new; a question always asks for something. */
export const isNoChangeBrief = (type: BriefType | string, noChange?: boolean): boolean =>
  noChange === true && (type === 'insight' || type === 'result');

/** The `metadata` keys of a brief's card and of its "nothing new" mark, which never go together. */
export const briefSurfaceMetadata = (
  noChange: boolean,
  surface?: A2uiSurfaceRecord,
): Pick<BriefMetadata, 'noChange' | 'surface'> =>
  noChange ? { noChange: true } : surface ? { surface } : {};
