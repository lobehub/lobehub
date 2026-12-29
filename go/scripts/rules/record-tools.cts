/** Which tools a request offers, and what the model reads about them. */
const { chance, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const { resolveServerCallLlmTooling } = load('apps/server/src/modules/AgentRuntime/adapters/serverCallLlmTooling.ts');
const { builtinTools } = load('packages/builtin-tools/src/index.ts');
const { CredsManifest } = load('packages/builtin-tool-creds/src/manifest.ts');
const { generateToolsFromManifest, ToolNameResolver } = load('packages/context-engine/src/engine/tools/index.ts');

const LEFT = CredsManifest.api.map((api: any) => api.name).filter((name: string) => name !== 'requestCredsInput');
const creds = builtinTools.find((tool: any) => tool.identifier === 'lobe-creds');
const roleOf = (channelApis: string[]) => creds.resolveRestrictedManifest({ allowedApiNames: LEFT, channelApis, restriction: 'unattended' }).systemRole;
const restricted = { 'lobe-creds': { alone: roleOf([]), apis: LEFT, channel: roleOf(['requestCredential']) } };

const IDS = ['web', 'files', 'mail', 'with space', 'lobe-activator', 'lobe-local-system', 'lobe-channel', 'lobe-creds'];
const manifest = (identifier: string) => {
  if (identifier === 'lobe-creds') return CredsManifest;
  const names = identifier === 'lobe-channel' ? ['requestCredential', 'send'] : ['read', 'write', 'ask', 'a b'];
  return {
    identifier,
    api: names.filter(() => chance(0.8)).map((name) => ({
      name, description: `${name} it`,
      parameters: pick([undefined, { type: 'object', properties: {} }, { type: 'object', properties: {}, required: ['x'] }, { type: 'string' }]),
      ...(name === 'ask' || chance(0.1) ? { humanIntervention: pick(['always', 'required']) } : {}),
    })),
    ...maybe({ meta: () => maybe({ title: () => pick(['Title', '']), description: () => 'about' }), systemRole: () => pick(['How to', '']), type: () => pick(['builtin', 'default', 'mcp', 'standalone']) }),
  };
};
const toolSet = () => {
  const manifestMap: any = {};
  for (const id of IDS) if (chance(0.7)) manifestMap[id] = manifest(id);
  const enabledToolIds = IDS.filter((id) => chance(0.6) && (manifestMap[id] || chance(0.1)));
  if (chance(0.1)) enabledToolIds.push(pick(IDS));
  const tools = enabledToolIds.flatMap((id) => (manifestMap[id] ? generateToolsFromManifest(manifestMap[id]) : []));
  return { enabledToolIds, manifestMap, sourceMap: Object.fromEntries(IDS.filter(() => chance(0.4)).map((id) => [id, pick(['builtin', 'mcp', 'composio'])])), tools, ...maybe({ deferredManifestMap: () => Object.fromEntries(some(2, () => pick(IDS)).map((id) => [id, manifest(id)])) }) };
};

(async () => {
  for (let i = 0; i < rounds * 20; i++) {
    const set = toolSet();
    const names = Object.entries(set.manifestMap).flatMap(([id, m]: any) => m.api.map((api: any) => new ToolNameResolver().generate(id, api.name, m.type)));
    await record('offer', {
      set,
      activated: some(3, () => { const id = pick(IDS); return { id, ...maybe({ manifest: () => manifest(id), source: () => pick(['discovery', 'mention', 'device', '']) }, 0.8) }; }),
      device: chance(0.4),
      finishing: chance(0.1),
      alone: chance(0.5),
      ...(chance(0.4) ? { allowed: names.filter(() => chance(0.7)) } : {}),
      restricted,
    }, (input: any) => {
      const { resolved, toolDiscoveryConfig } = resolveServerCallLlmTooling({ operationId: 'op', stepIndex: 1 }, {
        operationToolSet: input.set, activatedStepTools: input.activated, forceFinish: input.finishing,
        binding: input.device ? { device: { id: 'd1' } } : undefined,
        userInterventionConfig: { approvalMode: input.alone ? 'headless' : 'manual' },
      }, input.allowed);
      return { tools: resolved.tools, enabled: resolved.enabledToolIds, manifests: resolved.manifestMap, prompt: resolved.promptManifestMap, discovery: toolDiscoveryConfig ?? null, sources: resolved.sourceMap };
    });
  }
  process.exit(0);
})();
