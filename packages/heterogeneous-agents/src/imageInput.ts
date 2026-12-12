import { getHarnessDefinition } from './adapters/definitions';

/**
 * Whether the agent's input builder serialises image blocks (see
 * `HarnessDefinition.imageInput`). Unknown types, including remote-task agents
 * (OpenClaw, Hermes), have no image path.
 */
export const heteroAgentSupportsImageInput = (type?: string | null): boolean =>
  !!getHarnessDefinition(type)?.imageInput;
