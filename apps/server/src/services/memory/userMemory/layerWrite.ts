import type {
  UpdateActivityToolParsed,
  UpdateContextToolParsed,
  UpdatePreferenceToolParsed,
} from '@lobechat/memory-user-memory/schemas';

import {
  type ActivityEntryPayload,
  type ContextEntryPayload,
  type IdentityEntryBasePayload,
  type PreferenceEntryPayload,
  UserMemoryModel,
} from '@/database/models/userMemory';

/** Embeds one text; resolves undefined for empty input. */
export type UserMemoryTextEmbedder = (value?: string | null) => Promise<number[] | undefined>;

type LayerWriteModel = Pick<
  UserMemoryModel,
  'updateActivityEntry' | 'updateContextEntry' | 'updatePreferenceEntry'
>;

interface BaseSet {
  details?: string;
  memoryCategory?: string;
  memoryType?: string;
  summary?: string;
  tags?: string[];
  title?: string;
}

/**
 * Re-embed a text field only when the update supplies it. `undefined` leaves the stored vector
 * alone; an empty text clears it.
 */
const embedIfSet = async (embed: UserMemoryTextEmbedder, value: string | undefined) =>
  value === undefined ? undefined : ((await embed(value)) ?? null);

const assignDefined = <T extends object>(target: T, values: Partial<T>) => {
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  }
  return target;
};

const buildBasePayload = async (
  embed: UserMemoryTextEmbedder,
  set: BaseSet,
): Promise<IdentityEntryBasePayload> =>
  assignDefined<IdentityEntryBasePayload>(
    {},
    {
      details: set.details,
      detailsVector1024: await embedIfSet(embed, set.details),
      memoryCategory: set.memoryCategory,
      memoryType: set.memoryType,
      summary: set.summary,
      summaryVector1024: await embedIfSet(embed, set.summary),
      tags: set.tags,
      title: set.title,
    },
  );

const nonEmpty = <T extends object>(value: T) =>
  Object.keys(value).length > 0 ? value : undefined;

/** Apply a partial context update, re-embedding changed summary/details/description. */
export const updateContextMemoryEntry = async (
  model: LayerWriteModel,
  embed: UserMemoryTextEmbedder,
  input: UpdateContextToolParsed,
): Promise<boolean> => {
  const { withContext, ...set } = input.set;

  const base = await buildBasePayload(embed, set);
  const context = assignDefined<ContextEntryPayload>(
    {},
    {
      associatedObjects:
        withContext.associatedObjects === undefined
          ? undefined
          : (UserMemoryModel.parseAssociatedObjects(
              withContext.associatedObjects,
            ) as ContextEntryPayload['associatedObjects']),
      associatedSubjects:
        withContext.associatedSubjects === undefined
          ? undefined
          : (UserMemoryModel.parseAssociatedSubjects(
              withContext.associatedSubjects,
            ) as ContextEntryPayload['associatedSubjects']),
      currentStatus: withContext.currentStatus,
      description: withContext.description,
      descriptionVector: await embedIfSet(embed, withContext.description),
      scoreImpact: withContext.scoreImpact,
      scoreUrgency: withContext.scoreUrgency,
      // addContextMemory stores the memory tags on both rows
      tags: set.tags,
      title: withContext.title,
      type: withContext.type,
    },
  );

  return model.updateContextEntry({
    base: nonEmpty(base),
    context: nonEmpty(context),
    contextId: input.id,
  });
};

/** Apply a partial preference update, re-embedding changed summary/details/directives. */
export const updatePreferenceMemoryEntry = async (
  model: LayerWriteModel,
  embed: UserMemoryTextEmbedder,
  input: UpdatePreferenceToolParsed,
): Promise<boolean> => {
  const { withPreference, ...set } = input.set;

  // addPreferenceMemory keeps these three on the metadata of both rows
  const metadata = assignDefined<Record<string, unknown>>(
    {},
    {
      appContext: withPreference.appContext,
      extractedScopes: withPreference.extractedScopes,
      originContext: withPreference.originContext,
    },
  );

  const base = await buildBasePayload(embed, set);
  if (nonEmpty(metadata)) base.metadata = metadata;

  const preference = assignDefined<PreferenceEntryPayload>(
    {},
    {
      conclusionDirectives: withPreference.conclusionDirectives,
      conclusionDirectivesVector: await embedIfSet(embed, withPreference.conclusionDirectives),
      metadata: nonEmpty(metadata),
      scorePriority: withPreference.scorePriority,
      suggestions:
        withPreference.suggestions === undefined
          ? undefined
          : withPreference.suggestions.length > 0
            ? withPreference.suggestions.join('\n')
            : null,
      tags: set.tags,
      // addPreferenceMemory stores the memory type as the preference type
      type: set.memoryType,
    },
  );

  return model.updatePreferenceEntry({
    base: nonEmpty(base),
    preference: nonEmpty(preference),
    preferenceId: input.id,
  });
};

/** Apply a partial activity update, re-embedding changed summary/details/narrative/feedback. */
export const updateActivityMemoryEntry = async (
  model: LayerWriteModel,
  embed: UserMemoryTextEmbedder,
  input: UpdateActivityToolParsed,
): Promise<boolean> => {
  const { withActivity, ...set } = input.set;
  // addActivityMemory prefers the activity tags and mirrors them onto the base memory
  const tags = withActivity.tags ?? set.tags;

  const base = await buildBasePayload(embed, { ...set, tags });
  assignDefined(base, { metadata: withActivity.metadata, status: withActivity.status });

  const activity = assignDefined<ActivityEntryPayload>(
    {},
    {
      associatedLocations:
        withActivity.associatedLocations === undefined
          ? undefined
          : UserMemoryModel.parseAssociatedLocations(withActivity.associatedLocations),
      associatedObjects:
        withActivity.associatedObjects === undefined
          ? undefined
          : UserMemoryModel.parseAssociatedObjects(withActivity.associatedObjects),
      associatedSubjects:
        withActivity.associatedSubjects === undefined
          ? undefined
          : UserMemoryModel.parseAssociatedSubjects(withActivity.associatedSubjects),
      endsAt: withActivity.endsAt,
      feedback: withActivity.feedback,
      feedbackVector: await embedIfSet(embed, withActivity.feedback),
      metadata: withActivity.metadata,
      narrative: withActivity.narrative,
      narrativeVector: await embedIfSet(embed, withActivity.narrative),
      notes: withActivity.notes,
      startsAt: withActivity.startsAt,
      status: withActivity.status,
      tags,
      timezone: withActivity.timezone,
      type: withActivity.type,
    },
  );

  return model.updateActivityEntry({
    activity: nonEmpty(activity),
    activityId: input.id,
    base: nonEmpty(base),
  });
};
