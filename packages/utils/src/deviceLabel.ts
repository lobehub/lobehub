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

/** Client kinds (`CLI` / `Desktop`) among a device's live connections. */
export const deviceClientKinds = (device: DeviceLabelSource): string[] => [
  ...new Set(
    (device.channels ?? [])
      .map((c) => (c.channel ? CLIENT_LABELS[c.channel] : undefined))
      .filter((kind): kind is string => !!kind),
  ),
];

/**
 * For devices whose name another device in the list shares (separate
 * `lh connect --device-id` identities on one host), the shortest id prefix, at
 * least 6 characters, that no same-name sibling shares. Devices with a unique
 * name are absent: one device reached by several clients is one device.
 */
export const duplicateNameIdFragments = <T extends DeviceLabelSource>(
  devices: T[],
): Map<string, string> => {
  const fragments = new Map<string, string>();
  for (const device of devices) {
    const name = baseDeviceName(device);
    const siblings = devices.filter((d) => d !== device && baseDeviceName(d) === name);
    if (siblings.length === 0) continue;
    let length = 6;
    while (
      length < device.deviceId.length &&
      siblings.some((d) => d.deviceId.startsWith(device.deviceId.slice(0, length)))
    )
      length += 1;
    fragments.set(device.deviceId, device.deviceId.slice(0, length));
  }
  return fragments;
};

/**
 * One-line labels for places with no room for a second line (pickers, the
 * account pool): a duplicated name gets its client types and id fragment,
 * `Mac mini (CLI · a1b2c3)`; a unique name stays bare.
 */
export const labelDevices = <T extends DeviceLabelSource>(devices: T[]): Map<string, string> => {
  const fragments = duplicateNameIdFragments(devices);
  const labels = new Map<string, string>();
  for (const device of devices) {
    const name = baseDeviceName(device);
    const fragment = fragments.get(device.deviceId);
    labels.set(
      device.deviceId,
      fragment ? `${name} (${[...deviceClientKinds(device), fragment].join(' · ')})` : name,
    );
  }
  return labels;
};
