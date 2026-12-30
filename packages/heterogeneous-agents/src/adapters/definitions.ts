import { ampDefinition } from './amp/definition';
import { antigravityDefinition } from './antigravity/definition';
import { claudeCodeDefinition, claudeCodeSdkDefinition } from './claudeCode/definition';
import { codeBuddyDefinition } from './codeBuddy/definition';
import { codexDefinition } from './codex/definition';
import { copilotDefinition } from './copilot/definition';
import { cursorAcpDefinition, cursorDefinition } from './cursor/definition';
import { deepseekHarnessDefinition } from './deepseekHarness/definition';
import { devinDefinition } from './devin/definition';
import { droidAcpDefinition, droidDefinition } from './droid/definition';
import { grokBuildDefinition } from './grokBuild/definition';
import { kimiCodeDefinition } from './kimiCode/definition';
import { openCodeDefinition } from './opencode/definition';
import { piDefinition } from './pi/definition';
import { qoderDefinition } from './qoder/definition';
import { traeDefinition } from './trae/definition';
import type { HarnessDefinition } from './types';

/**
 * Every agent type this package can run, one entry per type. Capability tables
 * (image input, provider binding, server default, CLI detection, …) are derived
 * from these entries; add a harness by adding its definition here.
 */
export const HARNESS_DEFINITIONS = [
  ampDefinition,
  antigravityDefinition,
  claudeCodeDefinition,
  claudeCodeSdkDefinition,
  codeBuddyDefinition,
  codexDefinition,
  copilotDefinition,
  cursorDefinition,
  cursorAcpDefinition,
  deepseekHarnessDefinition,
  devinDefinition,
  droidDefinition,
  droidAcpDefinition,
  grokBuildDefinition,
  kimiCodeDefinition,
  openCodeDefinition,
  piDefinition,
  qoderDefinition,
  traeDefinition,
] as const;

export type HarnessDefinitionEntry = (typeof HARNESS_DEFINITIONS)[number];

export type HarnessType = HarnessDefinitionEntry['type'];

const DEFINITIONS_BY_TYPE = new Map<string, HarnessDefinition>(
  HARNESS_DEFINITIONS.map((definition) => [definition.type, definition]),
);

export const getHarnessDefinition = (
  type: string | null | undefined,
): HarnessDefinition | undefined => (type ? DEFINITIONS_BY_TYPE.get(type) : undefined);
