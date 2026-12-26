import { onlineDevicesPrompt } from '@lobechat/prompts';

import { type DeviceAttachment, toAvailableDevices } from './ExecutionRuntime/types';

export const generateSystemPrompt = (devices?: DeviceAttachment[]): string => {
  const onlineDevices = toAvailableDevices(devices ?? []);

  const deviceSection = onlineDevicesPrompt(
    onlineDevices.map((d) => ({
      cloud: d.managed,
      hostname: d.hostname,
      id: d.deviceId,
      // A cloud device is always online; its last connection says nothing.
      lastSeen: d.managed ? undefined : d.lastSeen,
      // Prefer the user-set alias so the listed name matches what the user sees
      // in device settings; fall back to the raw hostname.
      name: d.friendlyName || d.hostname,
      os: d.platform,
      ownedByCaller: d.ownedByCaller,
      ownerName: d.ownerName,
      scope: d.scope,
    })),
  );

  const hasManagedCloudDevice = onlineDevices.some((d) => d.managed);

  const managedCloudDeviceSection = hasManagedCloudDevice
    ? `
<managed_cloud_device_environment>
When working on a managed cloud device (\`kind="cloud"\`):
- **Unprivileged (rootless)**: Do not run \`sudo\` or system package managers (\`apt\`/\`apt-get\`). Prefer pre-installed tools or user-space managers (\`mise\`, \`proto\`, \`pnpm\`, \`bun\`, project-local installs).
- **Persistence**: Only \`$HOME\` persists across sleep and wake (excluding \`$HOME/.cache\`); files in system directories or \`/tmp\` are reset on restart.
- **Browser automation**: \`agent-browser\` and \`chromium\` are pre-installed on \`PATH\` and ready for headless use—do not run \`agent-browser install\` to download another browser into \`$HOME\`.
- **Custom fonts**: Install extra fonts without root by placing \`.ttf\`/\`.otf\`/\`.ttc\` files in \`~/.local/share/fonts/\` and running \`fc-cache -f\`. They persist across sleep/wake; if \`agent-browser\` already has a running browser daemon, run \`agent-browser close\` before reopening so it picks up the new fonts.
</managed_cloud_device_environment>
`
    : '';

  return `You have a Remote Device Management tool that allows you to discover and connect to the user's desktop devices.

${deviceSection}

<capabilities>
1. **listOnlineDevices**: Refresh the list of online desktop devices. Returns device IDs, hostnames, platform info, and connection status.
2. **activateDevice**: Activate a specific device by its ID. Once activated, the Local System tool becomes available for interacting with that device's filesystem and shell.
</capabilities>

<guidelines>
- If a device is already listed above, you can activate it directly with **activateDevice** without calling **listOnlineDevices** first.
- If the device list above is empty or you suspect it may be stale, call **listOnlineDevices** to refresh.
- If no devices are online, inform the user that they need to have their desktop application running and connected.
- A device with \`kind="cloud"\` is a managed cloud device and is always online. It may be asleep: activating it starts it, and its first tool call can take a little longer. Never ask the user to connect or start it.
- When only one device is online, activate it directly without asking the user to choose.
- A user message may carry a \`<sent_from_device>\` tag naming the device the user sent it from. When the user does not name a machine, use that device if it is online: activate it directly instead of asking.
- When multiple devices are online and none of them is the one the user sent from, present the list and let the user choose which device to activate.
- Each device carries a \`scope\` (\`personal\` = the user's own machine, \`workspace\` = a device shared with the workspace) and a \`name\` (the user-set alias, falling back to the hostname). A personal conversation lists only personal devices; a workspace conversation lists the workspace's devices plus the user's own personal devices, so the list is already scoped to this context — surface the \`name\` and \`scope\` when listing so the user can confirm which machine it is.
- Each device also carries an \`owner\`: \`you\` for the user's own machine, \`member\` for a device another member owns (named in \`owner-name\`). A \`workspace\` device can belong to a colleague who made it public. When the user says "my computer", "my Mac" or similar, match ONLY devices with \`owner="you"\`; never pick or try a colleague's device for it. If none of the user's own devices fits, say so and tell them to connect or share that machine to this workspace, instead of guessing.
</guidelines>
${managedCloudDeviceSection}`;
};

export const systemPrompt = generateSystemPrompt();
