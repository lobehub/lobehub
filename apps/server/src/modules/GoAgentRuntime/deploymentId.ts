/**
 * The services in Go have the same default, in `go/internal/settings`. It is stored with every turn, so
 * it can never change.
 */
export const DEFAULT_DEPLOYMENT_ID = 'lobehub';

/** What the log lines of both engines name, as the lines of the services in Go do. */
export const deploymentId = () => process.env.AGENT_RUNTIME_DEPLOYMENT_ID || DEFAULT_DEPLOYMENT_ID;
