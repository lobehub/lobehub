export interface DeviceLabelSource {
  /** Live connections, when the list knows them: `desktop` / `cli`. */
  channels?: { channel?: string | null }[];
  deviceId: string;
  friendlyName?: string | null;
  hostname?: string | null;
}

const CLIENT_LABELS: Record<string, string> = { cli: 'CLI', desktop: 'Desktop' };

/** The name a device goes by alone: its friendly name, else its hostname, else its id. */
export const baseDeviceName = (device: DeviceLabelSource) =>
  device.friendlyName || device.hostname || device.deviceId;

/**
 * Labels for a list of devices where machines sharing a name (several
 * `lh connect --device-id` connections, or the CLI and the desktop app on one
 * host) stay apart: a duplicated name gets its client type and a short device
 * id, `Mac mini (CLI · a1b2c3)`; a unique name stays bare.
 */
export const labelDevices = <T extends DeviceLabelSource>(devices: T[]): Map<string, string> => {
  const counts = new Map<string, number>();
  for (const device of devices) {
    const name = baseDeviceName(device);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const device of devices) {
    const name = baseDeviceName(device);
    if ((counts.get(name) ?? 0) < 2) {
      labels.set(device.deviceId, name);
      continue;
    }
    const kinds = [
      ...new Set(
        (device.channels ?? [])
          .map((c) => (c.channel ? CLIENT_LABELS[c.channel] : undefined))
          .filter(Boolean),
      ),
    ];
    // Same-name siblings: the shortest id prefix (at least 6) no sibling shares.
    const siblings = devices.filter((d) => baseDeviceName(d) === name && d !== device);
    let length = 6;
    while (
      length < device.deviceId.length &&
      siblings.some((d) => d.deviceId.startsWith(device.deviceId.slice(0, length)))
    )
      length += 1;
    const detail = [...kinds, device.deviceId.slice(0, length)].join(' · ');
    labels.set(device.deviceId, `${name} (${detail})`);
  }
  return labels;
};
