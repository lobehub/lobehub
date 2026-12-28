import type { DeviceVisitor } from '@/server/services/deviceGateway/visitorRoute';

/**
 * Device-execution wiring for the exec APIs, present only when the run's
 * execution plan routed a device (`plan.kind === 'device'` — the aiAgent sets
 * `context.activeDeviceId` from exactly that condition). When present,
 * `execScript` runs ON the device instead of the cloud sandbox: skill archives
 * are prepared device-side via the `prepareSkillDirectory` RPC and the command
 * executes through the local-system tool over the device gateway.
 */
export interface SkillDeviceExecution {
  deviceId: string;
  executionTimeoutMs?: number;
  /**
   * The run's resolved Local Sandbox decision (`context.localSandbox`), the
   * same value the local-system device-proxy applies to `runCommand`.
   */
  localSandbox?: boolean;
  /** `context.localSandboxNetwork`; only meaningful with {@link localSandbox}. */
  localSandboxNetwork?: boolean;
  /** The run's model and provider, exported to the command as `LOBEHUB_MODEL` / `LOBEHUB_PROVIDER`. */
  model?: string;
  operationId?: string;
  /**
   * Filesystem skills already living on the device (project/device SKILL.md).
   * execScript resolves their SKILL.md directory as cwd, mirroring the
   * prepared-archive skills.
   */
  projectSkills?: { location: string; name: string }[];
  provider?: string;
  /** Lazily resolved workspace principal — see `resolveRunWorkspaceId`. */
  resolveWorkspaceId: () => Promise<string | undefined>;
  /** The share visitor this run is for: the script then runs behind their fence, or not at all. */
  visitor?: DeviceVisitor;
  /** cwd fallback when no activated skill resolves to a directory. */
  workingDirectory?: string;
}
