interface TrpcRouter {
  _def: { procedures: Record<string, unknown> };
}

export const topLevelRouters = (router: TrpcRouter) => [
  ...new Set(Object.keys(router._def.procedures).map((path) => path.split('.')[0]!)),
];
