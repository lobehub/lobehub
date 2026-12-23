import { getShellSyntaxGuidance } from '@lobechat/builtin-tool-local-system';
import debug from 'debug';

import type { RunFacts } from '../runFacts';
import type { ToolDiscoveryResult } from './toolDiscovery';

const log = debug('lobe-server:ai-agent-service');

/** What a routed device reports about itself, for the placeholders of the
 * device instructions (`{{hostname}}`, `{{homePath}}`, ...). */
export async function readDeviceTemplateInfo(
  runFacts: Pick<RunFacts, 'deviceSystemInfo'>,
  {
    activeDeviceId: deviceId,
    activeDeviceScope,
    onlineDevices,
  }: Pick<ToolDiscoveryResult, 'activeDeviceId' | 'activeDeviceScope' | 'onlineDevices'>,
): Promise<Record<string, string>> {
  if (!deviceId) return {};
  try {
    // Tool discovery already asked this device for the same answer earlier
    // in the send window, so the run's fact reader serves it from there
    // (it also owns the personal / workspace scoping of the lookup).
    const systemInfo = await runFacts.deviceSystemInfo(deviceId, activeDeviceScope);
    if (!systemInfo) return {};
    const device = onlineDevices.find((d) => d.deviceId === deviceId);
    log('execAgent: fetched device system info for %s', deviceId);
    // Devices that don't report defaultShell run an older client whose
    // runner still hardcodes cmd.exe on Windows — describe that honestly
    // instead of the new PowerShell default.
    const defaultShell =
      systemInfo.defaultShell ?? (device?.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
    // Optional folders the device could not resolve must stay absent so the
    // template falls back to '(not reported)' instead of rendering undefined.
    const reported = {
      arch: systemInfo.arch,
      defaultShell,
      desktopPath: systemInfo.desktopPath,
      documentsPath: systemInfo.documentsPath,
      downloadsPath: systemInfo.downloadsPath,
      homePath: systemInfo.homePath,
      hostname: device?.hostname ?? 'unknown',
      musicPath: systemInfo.musicPath,
      picturesPath: systemInfo.picturesPath,
      platform: device?.platform ?? 'unknown',
      // Keep the syntax guidance consistent with the shell named above —
      // the system role references both placeholders in one sentence.
      shellSyntaxGuidance: getShellSyntaxGuidance(defaultShell),
      userDataPath: systemInfo.userDataPath,
      videosPath: systemInfo.videosPath,
      // `workingDirectory` is intentionally NOT taken from the live device
      // query — it only reports the daemon's process.cwd() (= `/` for a
      // Finder/Dock-launched app). The bound directory is resolved from the
      // persisted device row, and callers add it to this result.
    };
    return Object.fromEntries(
      Object.entries(reported).filter(([, value]) => value !== undefined),
    ) as Record<string, string>;
  } catch (error) {
    log('execAgent: failed to fetch device system info: %O', error);
    return {};
  }
}
