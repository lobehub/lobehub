// Replaces @lobechat/business-model-runtime in record-requests.mts: the routers
// come from the recorded call.
export const lobehubRouterRuntimeOptions = {
  id: 'lobehub',
  routers: () => (globalThis as any).recordRouters,
};
