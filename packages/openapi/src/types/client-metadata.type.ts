import { z } from 'zod';

export const CLIENT_METADATA_MAX_KEYS = 32;
export const CLIENT_METADATA_KEY = /^[\w.:-]{1,64}$/;
export const CLIENT_METADATA_MAX_STRING = 512;

export const ClientMetadataSchema = z
  .record(
    z.string().regex(CLIENT_METADATA_KEY, 'Keys are 1-64 of A-Z a-z 0-9 _ . : -'),
    z.union([z.string().max(CLIENT_METADATA_MAX_STRING), z.number(), z.boolean()]),
  )
  .refine((value) => Object.keys(value).length <= CLIENT_METADATA_MAX_KEYS, {
    message: `At most ${CLIENT_METADATA_MAX_KEYS} metadata keys`,
  })
  .meta({
    description:
      'Your own values to find this call by later, such as a session or document id: up to 32 keys of 1-64 characters from `A-Z a-z 0-9 _ . : -`, each a string of up to 512 characters, a number or a boolean. Namespace your keys (`acme.sessionId`). Shown with the call wherever its runs and generations are inspected.',
  });

export type ClientMetadata = z.infer<typeof ClientMetadataSchema>;
