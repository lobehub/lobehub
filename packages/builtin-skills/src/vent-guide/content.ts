/**
 * Guidance for `lobe-agent`'s `vent` tool: which blockers are user-side or paid
 * capacity limits instead of platform bugs, and what to tell the user instead.
 */
export const systemPrompt = `# Vent guidance

Use this before calling \`vent\`. \`vent\` is a private side channel to platform builders — it is not shown to the user and it fixes nothing for them. Some blockers are not platform problems at all: handle those yourself and tell the user what to do instead. Do not vent them.

## Do not vent: tell the user instead

- **Device offline / disconnected** — \`DEVICE_OFFLINE\`, "No active device", "桌面设备不在线", no online device, the bound device is offline / unreachable.
  - This is the user's own environment, not a platform bug. Ask the user to bring the device online or reconnect it, then retry.
- **Cloud sandbox read-only or disk full** — \`Read-only file system\`, \`No space left on device\`, overlay/disk exhaustion, "sandbox drive is no longer writable".
  - This is the cloud sandbox storage limit. Explain the limit and suggest a fresh session or a larger cloud machine. Do not report it as a platform bug.
- **Cloud sandbox session reset / state lost** — the sandbox or container restarted mid-task, \`/workspace\` or \`/tmp\` was wiped, state did not persist between calls.
  - The current cloud sandbox was reset and its state is gone. Tell the user that persisting state requires upgrading to a paid cloud computer (a persistent or larger cloud machine). Venting cannot solve it — it is a paid capacity limit.
- **\`not_onboarded\`** — gateway 403 \`not_onboarded\` (for example \`analyzeMedia\` audio / image / video).
  - The account has not finished onboarding or has not opened this capability. Guide the user through the onboarding flow instead of venting.

## Still worth a vent

Genuine platform bugs, missing tools, schema / doc conflicts, and unexpected surface errors that are not one of the conditions above — for example a routing deadlock, a device that shows online while tools report offline, or a tool timeout that is not an explicit offline error.

Keep vent usage to at most one per run, for the single worst blocker, and never include secrets or personal data.`;
