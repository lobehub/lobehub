import {
  CreateNewMessageParamsSchema,
  omitServerOwnedMessageMetadata,
  UpdateMessageParamsSchema,
} from '@lobechat/types';
import { z } from 'zod';

export const heterogeneousToolStateSnapshotSchema = z.object({
  operationId: z.string().min(1),
  snapshotSeq: z.number().int().positive(),
});

/** Any metadata a client may write, on whatever row the given id turns out to be. */
export const clientMetadataSchema = z
  .object({})
  .passthrough()
  .transform(omitServerOwnedMessageMetadata);

export const messageBatchOperationSchema = z.discriminatedUnion('type', [
  z.object({
    message: CreateNewMessageParamsSchema,
    type: z.literal('createMessage'),
  }),
  z.object({
    id: z.string(),
    type: z.literal('updateMessage'),
    value: UpdateMessageParamsSchema,
  }),
  z.object({
    id: z.string(),
    type: z.literal('updateToolMessage'),
    value: z.object({
      content: z.string().optional(),
      heterogeneousToolState: heterogeneousToolStateSnapshotSchema.optional(),
      metadata: clientMetadataSchema.optional(),
      pluginError: z.any().optional(),
      pluginState: z.record(z.string(), z.any()).optional(),
    }),
  }),
]);
