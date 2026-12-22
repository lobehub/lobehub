// Used by device discovery before any turn exists. Importing the planner
// here would initialize model and tool discovery just to check a version.
export const executionFeature = 'execution.redis.v1';
export const protocol = 'lobehub.loop.v1';
export const baseFeatures = ['turn.v1', 'sync.v1', 'park.v1', 'view.v1', 'switch.v1', 'context.v1'];
