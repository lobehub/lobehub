import path from 'node:path';

/** The `lh connect` options a daemon child is started with. */
export interface DaemonArgOptions {
  agentBrowser?: string;
  auv?: string;
  deviceId?: string;
  externalOnly?: boolean;
  gateway?: string;
  gatewayEngine?: string;
  managed?: boolean;
  public?: boolean;
  token?: string;
  verbose?: boolean;
  workspace?: string;
}

/** The command line that re-runs this `lh connect` as its daemon child. */
export function buildDaemonArgs(options: DaemonArgOptions): string[] {
  // Find the entry script (process.argv[1])
  const script = process.argv[1];
  const args = [script, 'connect'];

  if (options.token) args.push('--token', options.token);
  if (options.gateway) args.push('--gateway', options.gateway);
  if (options.gatewayEngine) args.push('--gateway-engine', options.gatewayEngine);
  if (options.deviceId) args.push('--device-id', options.deviceId);
  if (options.workspace) args.push('--workspace', options.workspace);
  if (options.public) args.push('--public');
  if (options.managed) args.push('--managed');
  if (options.auv) args.push('--auv', path.resolve(options.auv));
  if (options.agentBrowser) args.push('--agent-browser', path.resolve(options.agentBrowser));
  if (options.verbose) args.push('--verbose');
  if (options.externalOnly) args.push('--external-only');

  return args;
}
