import { mergeRouters } from '@/libs/trpc/lambda';

import { knowledgeItemsRouter } from './knowledgeItems';
import { orphansRouter } from './orphans';
import { queriesRouter } from './queries';
import { removeRouter } from './remove';
import { transferRouter } from './transfer';
import { updateRouter } from './update';
import { uploadRouter } from './upload';
import { usagesRouter } from './usages';

export const fileRouter = mergeRouters(
  uploadRouter,
  queriesRouter,
  knowledgeItemsRouter,
  removeRouter,
  orphansRouter,
  updateRouter,
  transferRouter,
  usagesRouter,
);

export type FileRouter = typeof fileRouter;
