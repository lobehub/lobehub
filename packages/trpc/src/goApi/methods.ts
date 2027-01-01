/**
 * The tRPC procedures that the API service in Go answers too, and as which method. This is the one
 * place that says so: the client sends nothing else there, and the main server lets a caller use a
 * method exactly when it lets it use the procedure.
 *
 * Both have to answer the same, so change them in one pull request. The `go-api` skill tells how,
 * and how to add one.
 */
export const GO_API_METHODS = {
  'message.getHeatmaps': 'lobehub.api.v1.StatsService/GetMessageHeatmap',
  'message.getTokenHeatmaps': 'lobehub.api.v1.StatsService/GetTokenHeatmap',
  'message.rankModels': 'lobehub.api.v1.StatsService/RankModels',
} as const;

export type GoApiProcedure = keyof typeof GO_API_METHODS;

export const isGoApiProcedure = (path: string): path is GoApiProcedure =>
  Object.hasOwn(GO_API_METHODS, path);

/** Where the services are, on the gateway and on the main server. The same as in `go/pkg/api/server`. */
export const GO_API_PREFIX = '/rpc';
