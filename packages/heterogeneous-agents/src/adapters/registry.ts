/**
 * Agent Adapter Registry
 *
 * Pairs each harness definition with its adapter constructor. Add a harness by
 * adding its definition to `definitions.ts` and one entry here.
 */

import type { LocalHeterogeneousAgentType } from '../config';
import { isLocalHeterogeneousType } from '../config';
import type { AgentEventAdapter } from '../types';
import {
  AmpAdapter,
  AntigravityAcpAdapter,
  ClaudeCodeAdapter,
  ClaudeCodeSdkAdapter,
  CodeBuddyAdapter,
  CodexAdapter,
  CopilotAcpAdapter,
  CursorAcpAdapter,
  CursorAdapter,
  DevinAcpAdapter,
  DroidAcpAdapter,
  DshAcpAdapter,
  GrokBuildAdapter,
  KimiCodeAdapter,
  OpenCodeAdapter,
  PiAdapter,
  QoderAdapter,
  TraeAcpAdapter,
} from '.';
import { ampDefinition } from './amp/definition';
import { antigravityDefinition } from './antigravity/definition';
import { claudeCodeDefinition, claudeCodeSdkDefinition } from './claudeCode/definition';
import { codeBuddyDefinition } from './codeBuddy/definition';
import { codexDefinition } from './codex/definition';
import { copilotDefinition } from './copilot/definition';
import { cursorAcpDefinition, cursorDefinition } from './cursor/definition';
import { deepseekHarnessDefinition } from './deepseekHarness/definition';
import type { HarnessType } from './definitions';
import { devinDefinition } from './devin/definition';
import { droidAcpDefinition, droidDefinition } from './droid/definition';
import { grokBuildDefinition } from './grokBuild/definition';
import { kimiCodeDefinition } from './kimiCode/definition';
import { openCodeDefinition } from './opencode/definition';
import { piDefinition } from './pi/definition';
import { qoderDefinition } from './qoder/definition';
import { traeDefinition } from './trae/definition';

const registry = {
  [ampDefinition.type]: () => new AmpAdapter(),
  [antigravityDefinition.type]: () => new AntigravityAcpAdapter(),
  [claudeCodeDefinition.type]: () => new ClaudeCodeAdapter(),
  [claudeCodeSdkDefinition.type]: () => new ClaudeCodeSdkAdapter(),
  [codeBuddyDefinition.type]: () => new CodeBuddyAdapter(),
  [codexDefinition.type]: () => new CodexAdapter(),
  [copilotDefinition.type]: () => new CopilotAcpAdapter(),
  [cursorDefinition.type]: () => new CursorAdapter(),
  [cursorAcpDefinition.type]: () => new CursorAcpAdapter(),
  /**
   * DeepSeek Harness over its `acp` profile. It carries no local CLI
   * install/auth descriptor: LobeHub drives the user-installed `dsh` as a
   * protocol runtime.
   */
  [deepseekHarnessDefinition.type]: () => new DshAcpAdapter(),
  [devinDefinition.type]: () => new DevinAcpAdapter(),
  [droidDefinition.type]: () => new DroidAcpAdapter(),
  [droidAcpDefinition.type]: () => new DroidAcpAdapter(),
  [grokBuildDefinition.type]: () => new GrokBuildAdapter(),
  [kimiCodeDefinition.type]: () => new KimiCodeAdapter(),
  [openCodeDefinition.type]: () => new OpenCodeAdapter(),
  [piDefinition.type]: () => new PiAdapter(),
  [qoderDefinition.type]: () => new QoderAdapter(),
  [traeDefinition.type]: () => new TraeAcpAdapter(),
} satisfies Record<HarnessType, () => AgentEventAdapter>;

/**
 * Create an adapter instance for the given agent type.
 */
export const createAdapter = (agentType: string): AgentEventAdapter => {
  if (!Object.hasOwn(registry, agentType)) {
    throw new Error(
      `Unknown agent type: "${agentType}". Available: ${Object.keys(registry).join(', ')}`,
    );
  }
  return registry[agentType as HarnessType]();
};

/**
 * List all registered agent types.
 */
export const listAgentTypes = (): string[] => Object.keys(registry);

/** Local CLI adapters that must match the shared descriptor catalog. */
export const listLocalAgentTypes = (): LocalHeterogeneousAgentType[] =>
  Object.keys(registry).filter(isLocalHeterogeneousType);
