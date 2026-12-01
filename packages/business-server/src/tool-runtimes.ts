import { channelRuntime } from '@/server/services/toolExecution/serverRuntimes/channel';
import type { ServerRuntimeRegistration } from '@/server/services/toolExecution/serverRuntimes/types';

/** Server runtimes of builtin tools registered alongside the built-in ones. */
export const businessServerRuntimes: ServerRuntimeRegistration[] = [channelRuntime];
