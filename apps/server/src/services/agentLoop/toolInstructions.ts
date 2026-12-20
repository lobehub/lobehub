import { create } from '@bufbuild/protobuf';
import { isBuiltinToolIdentifier } from '@lobechat/builtin-tools';
import {
  isModelPromptFeatureEnabled,
  type LobeToolManifest,
  renderToolInstructions,
} from '@lobechat/context-engine';
import { inlineVisualsPrompt } from '@lobechat/prompts';

import {
  type Material,
  MaterialSchema,
  type ToolDefinition,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import { version } from './sources';

type Manifests = Pick<ToolDiscoveryResult, 'toolManifestMap' | 'toolSourceMap'>;
type OfferedTool = Pick<ToolDefinition, 'namespace' | 'apiName'>;

export function toolMaterial(id: string, kind: string, text: string): Material {
  const value = { id, kind, text, origin: 'builtin-tools', required: true };
  return create(MaterialSchema, { ...value, version: version(value) });
}

/** Called only once the scoped builtin surface contains A2UI. */
export function inlineVisualsMaterial(model: string) {
  if (isModelPromptFeatureEnabled('inlineVisuals', model))
    return toolMaterial('inline-visuals', 'instruction', inlineVisualsPrompt);
}

/**
 * Prompt the effective, callable surface only. Discovery alone is not an
 * instruction grant. In particular an installed connector can shadow a
 * builtin identifier. Neither its label nor its role may enter system.
 */
export function toolInstructions(discovery: Manifests, tools: readonly OfferedTool[]) {
  const effective = new Map<string, Set<string>>();
  for (const tool of tools) {
    let calls = effective.get(tool.namespace);
    if (!calls) effective.set(tool.namespace, (calls = new Set()));
    calls.add(tool.apiName);
  }
  const trusted: LobeToolManifest[] = [];
  const result: Material[] = [];
  for (const namespace of [...effective.keys()].sort()) {
    const manifest: LobeToolManifest | undefined = discovery.toolManifestMap[namespace];
    if (
      !manifest ||
      manifest.identifier !== namespace ||
      !manifest.systemRole?.trim() ||
      !manifest.api?.length
    )
      continue;
    // Manifest-wide instructions can mention a privileged sibling API. A
    // narrowed surface already carries its own per-call descriptions.
    if (!manifest.api.every((api) => effective.get(namespace)?.has(api.name))) continue;
    const source = discovery.toolSourceMap[namespace];
    if (
      (!source || source === 'builtin') &&
      manifest.type === 'builtin' &&
      isBuiltinToolIdentifier(namespace)
    ) {
      trusted.push(manifest);
    } else {
      result.push(
        toolMaterial(
          'tool-reference:' + namespace,
          'tool-reference',
          JSON.stringify({ namespace, description: manifest.systemRole }),
        ),
      );
    }
  }
  if (trusted.length)
    result.unshift(
      toolMaterial('tool-instructions', 'instruction', renderToolInstructions(trusted)),
    );
  return result;
}
