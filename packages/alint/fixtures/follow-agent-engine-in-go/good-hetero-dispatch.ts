// @ts-nocheck — alint calibration fixture, not production code.
import { deviceGateway } from '@/server/services/deviceGateway';

const MAX_DISPATCH_ATTEMPTS = 3;

/** Starts Claude Code or Codex on the user's device. */
export const dispatchHeteroRun = async ({ agentType, cwd, deviceId, prompt, systemContext }) => {
  for (let attempt = 1; attempt <= MAX_DISPATCH_ATTEMPTS; attempt += 1) {
    const result = await deviceGateway.startHeteroRun({
      agentType,
      cwd,
      deviceId,
      prompt: `${systemContext}\n\n${prompt}`,
    });
    if (result.accepted) return result;
  }
  throw new Error('The device did not accept the run');
};
