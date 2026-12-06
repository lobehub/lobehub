import type { BuiltinServerRuntimeOutput } from '@lobechat/types';

import {
  type AddRunnerParams,
  type ProjectToolDevice,
  type ProjectToolEnvironment,
  type ProjectToolPersonalDevice,
  type ProjectToolRunner,
  type ProjectToolService,
  type RemoveRunnerParams,
  type ReorderRunnersParams,
  SANDBOX_RUNNER_ID,
  type SwitchRunnerParams,
  type SwitchToPersonalDeviceParams,
  type UpdateEnvironmentParams,
} from '../types';

const formatRunner = (runner: ProjectToolRunner, index: number) => {
  const mark = runner.current
    ? ' ← this conversation'
    : runner.pending
      ? ' ← this conversation from its next turn'
      : '';
  if (runner.kind === 'sandbox') return `${index + 1}. ${SANDBOX_RUNNER_ID} · cloud sandbox${mark}`;
  const presence =
    runner.online === undefined ? 'presence unknown' : runner.online ? 'online' : 'offline';
  const device = `${runner.deviceName || runner.deviceId || 'device'}${runner.platform ? ` (${runner.platform})` : ''}`;
  const pending = runner.runnable === false ? ' · not confirmed on the device yet' : '';
  return `${index + 1}. ${runner.id} · ${device} · ${presence} · ${runner.path}${pending}${mark}`;
};

const formatRunners = (runners: ProjectToolRunner[]) =>
  ['Runners, in priority order:', ...runners.map(formatRunner)].join('\n');

const formatPersonalDevice = (device: ProjectToolPersonalDevice) => {
  const mark = device.current
    ? 'this conversation runs here'
    : device.pending
      ? 'this conversation moves here from its next turn'
      : '';
  const presence =
    device.online === undefined ? 'presence unknown' : device.online ? 'online' : 'offline';
  return `Personal device (this conversation only, not a project runner): ${device.deviceName || device.deviceId} · ${presence} · ${device.path}${mark ? ` ← ${mark}` : ''}`;
};

const formatDeviceOwner = (device: ProjectToolDevice) => {
  if (device.personal)
    return " · the user's own personal device, not shared into this workspace: switchToPersonalDevice only, not addRunner";
  if (device.ownedByCaller === undefined) return '';
  if (device.ownedByCaller) return " · the user's own device";
  return ` · another member's device${device.ownerName ? ` (owner: ${device.ownerName})` : ''}`;
};

const formatDevices = (devices: ProjectToolDevice[]) =>
  devices.length === 0
    ? 'No devices are connected to this account or workspace.'
    : [
        'Devices that can be added as runners:',
        ...devices.map(
          (device) =>
            `- ${device.deviceId} · ${device.name}${device.platform ? ` (${device.platform})` : ''} · ${device.online ? 'online' : 'offline'}${formatDeviceOwner(device)}`,
        ),
      ].join('\n');

export const formatEnvironment = (environment: ProjectToolEnvironment) =>
  [
    'Repositories:',
    ...(environment.repositories.length === 0
      ? ['(none)']
      : environment.repositories.map(
          (repository) =>
            `- ${repository.url}${repository.ref ? ` @${repository.ref}` : ''}${repository.folder ? ` → ${repository.folder}` : ''}${repository.setupCommand ? ` · setup: ${repository.setupCommand}` : ''}`,
        )),
    `Setup command: ${environment.bootstrapCommand || '(none)'}`,
    `Variables (cloud sandbox only): ${environment.envNames.join(', ') || '(none)'}`,
    `Run notes: ${environment.notes || '(none)'}`,
  ].join('\n');

const failure = (error: unknown): BuiltinServerRuntimeOutput => {
  const message = error instanceof Error ? error.message : String(error);
  return { content: message, error: { message, type: 'PROJECT_TOOL_ERROR' }, success: false };
};

export class ProjectExecutionRuntime {
  constructor(private service: ProjectToolService) {}

  async listRunners(): Promise<BuiltinServerRuntimeOutput> {
    try {
      const { devices, personalDevice, runners } = await this.service.listRunners();
      return {
        content: [
          formatRunners(runners),
          personalDevice && formatPersonalDevice(personalDevice),
          formatDevices(devices),
        ]
          .filter(Boolean)
          .join('\n\n'),
        state: { runners },
        success: true,
      };
    } catch (error) {
      return failure(error);
    }
  }

  async getEnvironment(): Promise<BuiltinServerRuntimeOutput> {
    try {
      const environment = await this.service.getEnvironment();
      return { content: formatEnvironment(environment), state: { environment }, success: true };
    } catch (error) {
      return failure(error);
    }
  }

  async updateEnvironment(params: UpdateEnvironmentParams): Promise<BuiltinServerRuntimeOutput> {
    try {
      const environment = await this.service.updateEnvironment(params);
      return {
        content: `Environment updated. New conversations prepare it; ones already running keep what they built.\n${formatEnvironment(environment)}`,
        state: { environment },
        success: true,
      };
    } catch (error) {
      return failure(error);
    }
  }

  async addRunner(params: AddRunnerParams): Promise<BuiltinServerRuntimeOutput> {
    try {
      const runner = await this.service.addRunner(params);
      // A new folder goes in before a sandbox that is last, so read its real place.
      const { runners } = await this.service.listRunners();
      const position = runners.findIndex((item) => item.id === runner.id);
      const place =
        position === -1 ? '' : ` at position ${position + 1} of ${runners.length} in priority`;
      return {
        content: `Added runner ${runner.id} (${runner.path})${place}. Use reorderRunners to change the order.\n${formatRunners(runners)}`,
        state: { runners },
        success: true,
      };
    } catch (error) {
      return failure(error);
    }
  }

  async removeRunner(params: RemoveRunnerParams): Promise<BuiltinServerRuntimeOutput> {
    if (params.runnerId === SANDBOX_RUNNER_ID)
      return failure(new Error('The cloud sandbox cannot be removed; reorder it instead.'));
    try {
      await this.service.removeRunner(params);
      return {
        content: `Removed runner ${params.runnerId}. Files on the device are kept.`,
        success: true,
      };
    } catch (error) {
      return failure(error);
    }
  }

  async reorderRunners(params: ReorderRunnersParams): Promise<BuiltinServerRuntimeOutput> {
    try {
      const runners = await this.service.reorderRunners(params);
      return { content: formatRunners(runners), state: { runners }, success: true };
    } catch (error) {
      return failure(error);
    }
  }

  async switchRunner(params: SwitchRunnerParams): Promise<BuiltinServerRuntimeOutput> {
    if (params.runnerId === SANDBOX_RUNNER_ID)
      return failure(
        new Error(
          'A conversation cannot move to the cloud sandbox; start a new conversation for it.',
        ),
      );
    try {
      const runners = await this.service.switchRunner(params);
      const target = runners.find((runner) => runner.id === params.runnerId);
      const where = target
        ? `${target.deviceName || target.deviceId || 'device'} (${target.path})`
        : params.runnerId;
      return {
        content: `This conversation moves to ${where} when its next turn starts; this turn finishes where it is. Files and the CLI session on the current device do not follow.\n${formatRunners(runners)}`,
        state: { runners },
        success: true,
      };
    } catch (error) {
      return failure(error);
    }
  }

  async switchToPersonalDevice(
    params: SwitchToPersonalDeviceParams,
  ): Promise<BuiltinServerRuntimeOutput> {
    try {
      const device = await this.service.switchToPersonalDevice(params);
      return {
        content: `This conversation moves to ${device.deviceName || device.deviceId} (${device.path}) when its next turn starts; this turn finishes where it is. Only this conversation moves: the project's runners are unchanged. Files and the CLI session on the current device do not follow.`,
        success: true,
      };
    } catch (error) {
      return failure(error);
    }
  }
}

/** Same repository whatever the trailing `.git`, slash or case. */
export const sameRepository = (a: string, b: string) => {
  const normalize = (url: string) =>
    url
      .trim()
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .toLowerCase();
  return normalize(a) === normalize(b);
};

type Source = { kind: string; ref?: string; url?: string } & Record<string, unknown>;

/**
 * Applies a partial edit to a stored configuration: repositories removed, then
 * added (an already listed one is left as it is), setup and notes set or
 * cleared with "". Everything else, variables included, is kept as stored.
 */
export const applyEnvironmentEdit = <
  T extends { bootstrapCommand?: string; notes?: string; sources?: Source[] },
>(
  configuration: T,
  edit: UpdateEnvironmentParams,
): T => {
  let sources = [...(configuration.sources ?? [])];
  for (const url of edit.removeRepositories ?? [])
    sources = sources.filter((source) => !(source.url && sameRepository(source.url, url)));
  for (const { ref, url } of edit.addRepositories ?? []) {
    if (sources.some((source) => source.url && sameRepository(source.url, url))) continue;
    sources.push({ kind: 'git', url: url.trim(), ...(ref?.trim() && { ref: ref.trim() }) });
  }
  const next: T = { ...configuration, sources };
  if (edit.setupCommand !== undefined) next.bootstrapCommand = edit.setupCommand || undefined;
  if (edit.notes !== undefined) next.notes = edit.notes || undefined;
  return next;
};
