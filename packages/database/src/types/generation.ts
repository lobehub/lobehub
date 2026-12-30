export type GenerationTopicType = 'image' | 'music' | 'video';

/**
 * What a generation batch / topic delete reports about each generation it cascaded away: the
 * stored asset (object keys live in it) and the `files` row its main asset is counted under.
 */
export interface DeletedGeneration {
  asset: unknown;
  fileId: string | null;
}
