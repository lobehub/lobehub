import { mergeRouters } from '@/libs/trpc/lambda';

import { batchRouter } from './batch';
import { commentsRouter } from './comments';
import { credentialRouter } from './credential';
import { executionRouter } from './execution';
import { lifecycleRouter } from './lifecycle';
import { queriesRouter } from './queries';
import { relationsRouter } from './relations';
import { reviewRouter } from './review';
import { updateRouter } from './update';

export const taskRouter = mergeRouters(
  batchRouter,
  lifecycleRouter,
  relationsRouter,
  commentsRouter,
  credentialRouter,
  executionRouter,
  queriesRouter,
  reviewRouter,
  updateRouter,
);
