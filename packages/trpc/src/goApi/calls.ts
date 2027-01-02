import { type HeatmapDay, StatsService } from '@lobechat/proto/api/stats';
import { createWebClient } from '@lobechat/proto/web';
import type { inferRouterOutputs } from '@trpc/server';

import type { LambdaRouter } from '@/server/routers/lambda';

import { GO_API_PREFIX, type GoApiProcedure } from './methods';

type Outputs = inferRouterOutputs<LambdaRouter>;

/** What the procedure returns, by its path. */
type Output<Path extends GoApiProcedure> = Path extends `${infer R}.${infer P}`
  ? R extends keyof Outputs
    ? P extends keyof Outputs[R]
      ? Outputs[R][P]
      : never
    : never
  : never;

export interface CallOptions {
  headers: HeadersInit;
  signal?: AbortSignal;
}

type Calls = {
  [Path in GoApiProcedure]: (options: CallOptions, input: unknown) => Promise<Output<Path>>;
};

const toDays = (days: HeatmapDay[]) =>
  days.map(({ count, date, level }) => ({ count: Number(count), date, level }));

/**
 * Each call in the form of its tRPC procedure, so that nothing in the app has to know who answered.
 * It is loaded when a user has chosen the service in Go.
 */
export const createGoApiCalls = (fetch: typeof globalThis.fetch): Calls => {
  const stats = createWebClient(StatsService, { baseUrl: GO_API_PREFIX, fetch });

  return {
    'message.getHeatmaps': async (options) =>
      toDays((await stats.getMessageHeatmap({}, options)).days),
    'message.getTokenHeatmaps': async (options) =>
      toDays((await stats.getTokenHeatmap({}, options)).days),
    'message.rankModels': async (options) =>
      (await stats.rankModels({}, options)).models.map(({ count, model }) => ({
        count: Number(count),
        id: model,
      })),
  };
};
