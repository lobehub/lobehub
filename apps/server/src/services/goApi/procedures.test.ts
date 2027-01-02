// @vitest-environment node
import { StatsService } from '@lobechat/proto/api/stats';
import { describe, expect, it } from 'vitest';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { GO_API_METHODS } from '@/libs/trpc/goApi/methods';
import { lambdaRouter } from '@/server/routers/lambda';

describe('GO_API_METHODS', () => {
  const procedures = (lambdaRouter as any)._def.procedures as Record<string, any>;

  // DeviceKeyService is not here: it has no procedure, and the choice in Labs is not about it.
  it('has every method of the services that answer the same', () => {
    const methods = [StatsService].flatMap(({ methods, typeName }) =>
      methods.map(({ name }) => `${typeName}/${name}`),
    );
    expect(Object.values<string>(GO_API_METHODS).sort()).toEqual(methods.sort());
  });

  /**
   * Go only knows who sent the request and for which workspace. A middleware that decides something
   * else, or an input that the message in protobuf does not have, would be missing there.
   */
  it.each(Object.keys(GO_API_METHODS))('%s has no rule that Go would miss', (path) => {
    const { inputs, middlewares, type } = procedures[path]._def;
    const shared = (wsCompatProcedure as any)._def.middlewares.length;

    expect(type).toBe('query');
    expect(inputs).toHaveLength(0);
    // The database, its models, and the resolver.
    expect(middlewares.length - shared).toBe(3);
  });
});
