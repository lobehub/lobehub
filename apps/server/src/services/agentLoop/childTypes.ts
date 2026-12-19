import { z } from 'zod';

/** A private host link, never part of the user-supplied run context. */
export const childLinkSchema = z.object({
  actionId: z.string().min(1),
  background: z.boolean(),
  depth: z.number().int().positive().max(8),
  dispatchId: z.string().min(1),
  virtual: z.boolean(),
  parentTurn: z.string().min(1),
});

export type ChildLink = z.infer<typeof childLinkSchema>;

export type ChildSource = {
  kind: 'child';
  sourceId: string;
  dispatchId: string;
  parentTurn: string;
};
