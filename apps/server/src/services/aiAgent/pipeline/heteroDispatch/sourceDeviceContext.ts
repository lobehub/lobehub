import { escapeXmlAttr } from '@lobechat/prompts';
import type { SourceDeviceMetadata } from '@lobechat/types';

/**
 * Tells an external CLI agent (Claude Code, Codex…) which of the user's
 * machines this turn was sent from — the hetero counterpart of the context
 * engine's `SourceDeviceInjector`, with the same `<sent_from_device>` tag.
 *
 * Such an agent runs on one machine and reaches the user's others through
 * `lh device exec`, so the hint names the device id it needs for that and says
 * to stay local when the user is already on the machine it runs on.
 */
export const formatSourceDeviceContext = (
  device: SourceDeviceMetadata | undefined,
): string | undefined => {
  if (!device?.id) return undefined;

  const attrs = [`id="${escapeXmlAttr(device.id)}"`];
  if (device.name) attrs.push(`name="${escapeXmlAttr(device.name)}"`);
  if (device.platform) attrs.push(`os="${escapeXmlAttr(device.platform)}"`);

  return `<sent_from_device ${attrs.join(' ')} />
The user sent this message from the device above. When they say "this computer", "my desktop" or ask about local files without naming a machine, they mean this one. If it is not the machine you are running on, run commands there with \`lh device exec ${device.id} -- <command>\` (the id is then remembered for this conversation, so later calls can use \`lh device exec -- <command>\`).`;
};
