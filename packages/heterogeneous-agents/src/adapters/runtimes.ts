/**
 * Runtime Registry
 *
 * One launch runtime per local CLI type, shared by Desktop and `lh hetero exec`.
 * Node-only: browser code reads `definitions.ts` instead.
 */

import type { LocalHeterogeneousAgentType } from '../config';
import { ampDefinition } from './amp/definition';
import { AmpRuntime } from './amp/runtime';
import { antigravityDefinition } from './antigravity/definition';
import { AntigravityRuntime } from './antigravity/runtime';
import { claudeCodeDefinition } from './claudeCode/definition';
import { ClaudeCodeRuntime } from './claudeCode/runtime';
import { codeBuddyDefinition } from './codeBuddy/definition';
import { CodeBuddyRuntime } from './codeBuddy/runtime';
import { codexDefinition } from './codex/definition';
import { CodexRuntime } from './codex/runtime';
import { copilotDefinition } from './copilot/definition';
import { GitHubCopilotRuntime } from './copilot/runtime';
import { cursorDefinition } from './cursor/definition';
import { CursorRuntime } from './cursor/runtime';
import { devinDefinition } from './devin/definition';
import { DevinRuntime } from './devin/runtime';
import { droidDefinition } from './droid/definition';
import { DroidRuntime } from './droid/runtime';
import { grokBuildDefinition } from './grokBuild/definition';
import { GrokBuildRuntime } from './grokBuild/runtime';
import { kimiCodeDefinition } from './kimiCode/definition';
import { KimiCodeRuntime } from './kimiCode/runtime';
import { openCodeDefinition } from './opencode/definition';
import { OpenCodeRuntime } from './opencode/runtime';
import { piDefinition } from './pi/definition';
import { PiRuntime } from './pi/runtime';
import { qoderDefinition } from './qoder/definition';
import { QoderRuntime } from './qoder/runtime';
import type { HarnessRuntime } from './runtimeTypes';
import { traeDefinition } from './trae/definition';
import { TraeRuntime } from './trae/runtime';

const runtimes = {
  [ampDefinition.type]: new AmpRuntime(),
  [antigravityDefinition.type]: new AntigravityRuntime(),
  [claudeCodeDefinition.type]: new ClaudeCodeRuntime(),
  [codeBuddyDefinition.type]: new CodeBuddyRuntime(),
  [codexDefinition.type]: new CodexRuntime(),
  [copilotDefinition.type]: new GitHubCopilotRuntime(),
  [cursorDefinition.type]: new CursorRuntime(),
  [devinDefinition.type]: new DevinRuntime(),
  [droidDefinition.type]: new DroidRuntime(),
  [grokBuildDefinition.type]: new GrokBuildRuntime(),
  [kimiCodeDefinition.type]: new KimiCodeRuntime(),
  [openCodeDefinition.type]: new OpenCodeRuntime(),
  [piDefinition.type]: new PiRuntime(),
  [qoderDefinition.type]: new QoderRuntime(),
  [traeDefinition.type]: new TraeRuntime(),
} satisfies Record<LocalHeterogeneousAgentType, HarnessRuntime>;

export const getHarnessRuntime = (agentType: string): HarnessRuntime => {
  if (!Object.hasOwn(runtimes, agentType)) {
    throw new Error(`Unknown heterogeneous agent type: ${agentType}`);
  }
  return runtimes[agentType as keyof typeof runtimes];
};

/** The one-shot argv builder, or a clear error for a harness that runs only over its session transport. */
export const getHarnessArgsBuilder = (
  agentType: string,
): NonNullable<HarnessRuntime['buildArgs']> => {
  const runtime = getHarnessRuntime(agentType);
  if (!runtime.buildArgs) {
    throw new Error(`${agentType} runs over its session transport, not a one-shot CLI spawn`);
  }
  return runtime.buildArgs.bind(runtime);
};
