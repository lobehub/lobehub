import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { VISITOR_DIRECTORIES_FOLDER } from '@lobechat/types';

import type { AgentShareGate } from '../shareGate/types';

/** What the prompt says of the device, for a visitor who works behind a fence on it. */
export const toVisitorDeviceSystemInfo = (
  { arch, defaultShell, homePath, platform, shellSyntaxGuidance }: Record<string, string>,
  { agentId, visitorUserId }: Pick<AgentShareGate, 'agentId' | 'visitorUserId'>,
): Record<string, string> => {
  const known = Object.fromEntries(
    Object.entries({ arch, defaultShell, platform, shellSyntaxGuidance }).filter(
      ([, value]) => value !== undefined,
    ),
  );
  // Unknown while the machine is waking. The device then starts every call in the visitor's
  // directory by itself.
  if (!homePath) return known;
  // The owner's own folders are out of reach, so the prompt does not name them.
  const directory = `${homePath}/${VISITOR_DIRECTORIES_FOLDER}/${agentId}/${visitorUserId}`;
  return { ...known, homePath: directory, workingDirectory: directory };
};

/** Tells the model what a visitor's run can reach, so it does not probe the machine to find out. */
const describeVisitorFence = (sharedPaths: string[]) => `<visitor_access>
This conversation is with a visitor of a shared Agent. These tools run on the Agent owner's cloud machine, isolated for this visitor:
- The working directory belongs to this visitor alone (read and write). It is there again in their next conversation. The Agent's owner can see its files. It holds up to 2 GB. Use relative paths, and $TMPDIR for temporary files.
${
  sharedPaths.length > 0
    ? `- The owner shares these directories with visitors (read only). Look here for the scripts and material this Agent works with:\n${sharedPaths.map((path) => `  - ${path}`).join('\n')}`
    : '- The owner shares no other directories with visitors.'
}
- Every other path is refused, /tmp included. A refusal is final: do not look for a way around it.
- The network is limited to public HTTP and HTTPS addresses. A server started here cannot be reached.
</visitor_access>`;

export const applyVisitorFenceContext = (
  toolSet: { manifestMap: Record<string, LobeToolManifest> },
  { visitorFence }: Pick<AgentShareGate, 'visitorFence'>,
): void => {
  const manifest = toolSet.manifestMap[LocalSystemIdentifier];
  if (!visitorFence || !manifest) return;
  toolSet.manifestMap[LocalSystemIdentifier] = {
    ...manifest,
    systemRole: [manifest.systemRole, describeVisitorFence(visitorFence.sharedPaths)]
      .filter(Boolean)
      .join('\n\n'),
  };
};
