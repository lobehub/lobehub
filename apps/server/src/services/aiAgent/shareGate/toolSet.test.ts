import {
  ActivatorApiName,
  getSystemPromptForShareVisitor as getActivatorSystemPromptForShareVisitor,
  LobeActivatorIdentifier,
  systemPrompt as activatorSystemPrompt,
} from '@lobechat/builtin-tool-activator';
import {
  AgentDocumentsApiName,
  AgentDocumentsIdentifier,
  AgentDocumentsManifest,
  agentShareSystemPrompt,
} from '@lobechat/builtin-tool-agent-documents';
import { AgentManagementIdentifier } from '@lobechat/builtin-tool-agent-management';
import { AuvIdentifier } from '@lobechat/builtin-tool-auv';
import { CalculatorIdentifier } from '@lobechat/builtin-tool-calculator';
import {
  LobeAgentApiName,
  LobeAgentIdentifier,
  systemPromptForShareVisitor,
} from '@lobechat/builtin-tool-lobe-agent';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import {
  MemoryApiName,
  MemoryIdentifier,
  memoryReadOnlySystemPrompt,
} from '@lobechat/builtin-tool-memory';
import { RemoteDeviceIdentifier } from '@lobechat/builtin-tool-remote-device';
import {
  agentShareSystemPrompt as skillsAgentShareSystemPrompt,
  SkillsApiName,
  SkillsIdentifier,
  SkillsManifest,
} from '@lobechat/builtin-tool-skills';
import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import { generateToolsFromManifest } from '@lobechat/context-engine';
import { describe, expect, it } from 'vitest';

import { buildToolDiscoveryConfig } from '@/server/modules/AgentRuntime/executorHelpers';

import { applyShareGateToToolSet } from '.';
import { buildGate, buildToolSet, toolName } from './testUtils';

describe('applyShareGateToToolSet', () => {
  it('drops everything the owner picker did not enable', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: 'calculate' }], identifier: CalculatorIdentifier },
      { apis: [{ name: 'searchAgent' }], identifier: AgentManagementIdentifier },
    ]);

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ identifier: CalculatorIdentifier }] }),
    );

    expect(toolSet.enabledToolIds).toEqual([CalculatorIdentifier]);
    expect(toolSet.activatableToolIds).toEqual([CalculatorIdentifier]);
    expect(Object.keys(toolSet.manifestMap)).toEqual([CalculatorIdentifier]);
    expect(Object.keys(toolSet.sourceMap)).toEqual([CalculatorIdentifier]);
    expect(Object.keys(toolSet.executorMap)).toEqual([CalculatorIdentifier]);
    expect(toolSet.tools).toHaveLength(1);
  });

  it('drops a builtin the owner enabled but the master allowlist denies', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: 'searchAgent' }], identifier: AgentManagementIdentifier },
    ]);

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ identifier: AgentManagementIdentifier }] }),
    );

    expect(toolSet.enabledToolIds).toEqual([]);
    expect(toolSet.manifestMap).toEqual({});
    expect(toolSet.tools).toEqual([]);
  });

  it('keeps a non-builtin plugin the owner enabled', () => {
    const toolSet = buildToolSet([{ apis: [{ name: 'run' }], identifier: 'mcp-github' }]);
    toolSet.manifestMap['mcp-github'].systemRole = 'Use run for repository operations.';

    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ identifier: 'mcp-github' }] }));

    expect(toolSet.enabledToolIds).toEqual(['mcp-github']);
    expect(toolSet.manifestMap['mcp-github'].systemRole).toBe('Use run for repository operations.');
  });

  it('drops a granted MCP server that only the creator machine can reach', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: 'read_file' }], identifier: 'mcp-fs', type: 'mcp' },
      { apis: [{ name: 'query' }], identifier: 'mcp-lan', type: 'mcp' },
      { apis: [{ name: 'run' }], identifier: 'mcp-remote', type: 'mcp' },
    ]);
    (toolSet.manifestMap['mcp-fs'] as any).mcpParams = {
      args: [],
      command: 'npx',
      name: 'mcp-fs',
      type: 'stdio',
    };
    (toolSet.manifestMap['mcp-lan'] as any).mcpParams = {
      name: 'mcp-lan',
      type: 'http',
      url: 'http://192.168.1.20:8000/mcp',
    };
    (toolSet.manifestMap['mcp-remote'] as any).mcpParams = {
      name: 'mcp-remote',
      type: 'http',
      url: 'https://mcp.example.com/mcp',
    };
    toolSet.executorMap['mcp-fs'] = 'client';

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [
          { identifier: 'mcp-fs' },
          { identifier: 'mcp-lan' },
          { identifier: 'mcp-remote' },
        ],
      }),
    );

    expect(toolSet.enabledToolIds).toEqual(['mcp-remote']);
    expect(toolSet.activatableToolIds).toEqual(['mcp-remote']);
    expect(Object.keys(toolSet.manifestMap)).toEqual(['mcp-remote']);
    expect(toolSet.executorMap).not.toHaveProperty('mcp-fs');
    expect(toolSet.tools!.map((tool) => tool.function.name)).toEqual([
      toolName('mcp-remote', 'run', 'mcp'),
    ]);
  });

  it('keeps device builtins and a granted device-only MCP only under the share device grant', () => {
    const build = () => {
      const toolSet = buildToolSet([
        { apis: [{ name: 'runCommand' }], identifier: LocalSystemIdentifier },
        { apis: [{ name: 'activateDevice' }], identifier: RemoteDeviceIdentifier },
        { apis: [{ name: 'read_file' }], identifier: 'mcp-fs', type: 'mcp' },
        { apis: [{ name: 'query' }], identifier: 'mcp-lan', type: 'mcp' },
      ]);
      (toolSet.manifestMap['mcp-fs'] as any).mcpParams = { name: 'mcp-fs', type: 'stdio' };
      (toolSet.manifestMap['mcp-lan'] as any).mcpParams = {
        name: 'mcp-lan',
        type: 'http',
        url: 'http://192.168.1.20:8000/mcp',
      };
      return toolSet;
    };
    // The device builtin needs no tool grant; device-only MCPs still do; the
    // remote-device picker never reaches a visitor.
    const config = { toolGrants: [{ identifier: 'mcp-fs' }] };

    const denied = build();
    applyShareGateToToolSet(denied, buildGate(config));
    expect(denied.enabledToolIds).toEqual([]);

    const granted = build();
    applyShareGateToToolSet(granted, { ...buildGate(config), canUseDevice: true });
    expect(granted.enabledToolIds).toEqual([LocalSystemIdentifier, 'mcp-fs']);
    expect(Object.keys(granted.manifestMap)).toEqual([LocalSystemIdentifier, 'mcp-fs']);
  });

  it('collapses the whole set when no tools are enabled', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: 'calculate' }], identifier: CalculatorIdentifier },
    ]);

    applyShareGateToToolSet(toolSet, buildGate());

    expect(toolSet.enabledToolIds).toEqual([]);
    expect(toolSet.tools).toEqual([]);
  });

  it('narrows a per-API grant down to just the named API', () => {
    const toolSet = buildToolSet([
      {
        apis: [{ name: LobeAgentApiName.analyzeMedia }, { name: LobeAgentApiName.updatePlan }],
        identifier: LobeAgentIdentifier,
      },
    ]);

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ apis: [LobeAgentApiName.analyzeMedia], identifier: LobeAgentIdentifier }],
      }),
    );

    // The identifier itself stays enabled (it has a surviving API)...
    expect(toolSet.enabledToolIds).toEqual([LobeAgentIdentifier]);
    // ...but only the granted API remains on the manifest and the
    // function-calling schema.
    expect(toolSet.manifestMap[LobeAgentIdentifier].api.map((api) => api.name)).toEqual([
      LobeAgentApiName.analyzeMedia,
    ]);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName(LobeAgentIdentifier, LobeAgentApiName.analyzeMedia),
    ]);
  });

  it('drops the whole tool when a per-API grant names no surviving API', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: LobeAgentApiName.analyzeMedia }], identifier: LobeAgentIdentifier },
    ]);

    // Granted API name does not exist on this manifest at all (e.g. stale
    // config from a renamed API) — zero APIs survive, so the identifier is
    // dropped entirely rather than left offering nothing.
    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ apis: ['noSuchApi'], identifier: LobeAgentIdentifier }] }),
    );

    expect(toolSet.enabledToolIds).toEqual([]);
    expect(toolSet.manifestMap).toEqual({});
    expect(toolSet.tools).toEqual([]);
  });

  it('lets a toolset-level entry grant every surviving API, overriding a redundant per-API entry', () => {
    const toolSet = buildToolSet([
      {
        apis: [{ name: LobeAgentApiName.analyzeMedia }, { name: LobeAgentApiName.updatePlan }],
        identifier: LobeAgentIdentifier,
      },
    ]);

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [
          { identifier: LobeAgentIdentifier },
          { apis: [LobeAgentApiName.analyzeMedia], identifier: LobeAgentIdentifier },
        ],
      }),
    );

    expect(toolSet.manifestMap[LobeAgentIdentifier].api.map((api) => api.name).sort()).toEqual(
      [LobeAgentApiName.analyzeMedia, LobeAgentApiName.updatePlan].sort(),
    );
  });

  it('strips callSubAgent and pins the dispatch-free systemRole', () => {
    const toolSet = buildToolSet([
      {
        apis: [
          { name: LobeAgentApiName.callSubAgent },
          { name: LobeAgentApiName.cancelSubAgent },
          { name: LobeAgentApiName.analyzeMedia },
        ],
        identifier: LobeAgentIdentifier,
      },
    ]);

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ identifier: LobeAgentIdentifier }] }),
    );

    const manifest = toolSet.manifestMap[LobeAgentIdentifier];
    expect(manifest.api.map((api) => api.name)).toEqual([LobeAgentApiName.analyzeMedia]);
    expect(manifest.systemRole).toBe(systemPromptForShareVisitor);
    // Visitors are never granted lobe-task, so the prompt must not point at it.
    expect(manifest.systemRole).not.toContain('lobe-task');
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName(LobeAgentIdentifier, LobeAgentApiName.analyzeMedia),
    ]);
  });

  it('keeps only the visitor Channel APIs, including ones the shared name list does not know', () => {
    const toolSet = buildToolSet([
      {
        apis: [
          { name: ChannelApiName.readMessages },
          { name: ChannelApiName.readMessage },
          { name: ChannelApiName.listChannels },
          { name: ChannelApiName.postMessage },
          { name: ChannelApiName.sendMessage },
          // Served by a deployment's own Channel tool, absent from `ChannelApiName`.
          { name: 'archiveThread' },
          { name: 'requestCredential' },
        ],
        identifier: ChannelIdentifier,
      },
    ]);

    applyShareGateToToolSet(toolSet, buildGate());

    const visitorApis = [
      ChannelApiName.listChannels,
      ChannelApiName.postMessage,
      ChannelApiName.readMessage,
      ChannelApiName.readMessages,
    ];
    expect(toolSet.manifestMap[ChannelIdentifier].api.map((api) => api.name).sort()).toEqual(
      visitorApis,
    );
    expect(toolSet.tools!.map((tool: any) => tool.function.name).sort()).toEqual(
      visitorApis.map((apiName) => toolName(ChannelIdentifier, apiName)).sort(),
    );
  });

  it('drops a memory tool without allowReadMemory and strips its writes with it', () => {
    const build = () =>
      buildToolSet([
        {
          apis: [
            { name: MemoryApiName.queryTaxonomyOptions },
            { name: MemoryApiName.searchUserMemory },
            { name: MemoryApiName.addContextMemory },
          ],
          identifier: MemoryIdentifier,
        },
      ]);

    const denied = build();
    applyShareGateToToolSet(denied, buildGate({ toolGrants: [{ identifier: MemoryIdentifier }] }));
    expect(denied.manifestMap[MemoryIdentifier]).toBeUndefined();
    expect(denied.enabledToolIds).toEqual([]);

    const granted = build();
    applyShareGateToToolSet(
      granted,
      buildGate({ allowReadMemory: true, toolGrants: [{ identifier: MemoryIdentifier }] }),
    );
    expect(granted.manifestMap[MemoryIdentifier].api.map((api) => api.name)).toEqual([
      MemoryApiName.queryTaxonomyOptions,
      MemoryApiName.searchUserMemory,
    ]);
    expect(granted.manifestMap[MemoryIdentifier].systemRole).toBe(memoryReadOnlySystemPrompt);
    expect(granted.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName(MemoryIdentifier, MemoryApiName.queryTaxonomyOptions),
      toolName(MemoryIdentifier, MemoryApiName.searchUserMemory),
    ]);
  });

  it('keeps only Share-scoped Agent Documents authoring APIs', () => {
    const toolSet = buildToolSet([
      {
        apis: Object.values(AgentDocumentsApiName).map((name) => ({ name })),
        identifier: AgentDocumentsIdentifier,
      },
    ]);
    toolSet.manifestMap[AgentDocumentsIdentifier] = AgentDocumentsManifest;
    toolSet.tools = generateToolsFromManifest(AgentDocumentsManifest);

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ identifier: AgentDocumentsIdentifier }] }),
    );

    const manifest = toolSet.manifestMap[AgentDocumentsIdentifier];
    expect(manifest.api.map((api) => api.name).sort()).toEqual(
      [
        AgentDocumentsApiName.createDocument,
        AgentDocumentsApiName.listDocuments,
        AgentDocumentsApiName.modifyNodes,
        AgentDocumentsApiName.readDocument,
        AgentDocumentsApiName.renameDocument,
        AgentDocumentsApiName.replaceDocumentContent,
      ].sort(),
    );
    expect(manifest.systemRole).toBe(agentShareSystemPrompt);
    expect(manifest.meta?.description).toBe(
      'Create, list, read, edit, and rename documents isolated to the current shared-agent topic.',
    );

    const createDocument = manifest.api.find(
      (api) => api.name === AgentDocumentsApiName.createDocument,
    );
    const listDocuments = manifest.api.find(
      (api) => api.name === AgentDocumentsApiName.listDocuments,
    );
    expect(Object.keys(createDocument!.parameters.properties).sort()).toEqual(['content', 'title']);
    expect(Object.keys(listDocuments!.parameters.properties)).toEqual([]);

    const createDocumentTool = toolSet.tools!.find(
      (tool: any) =>
        tool.function.name ===
        toolName(AgentDocumentsIdentifier, AgentDocumentsApiName.createDocument),
    );
    const listDocumentsTool = toolSet.tools!.find(
      (tool: any) =>
        tool.function.name ===
        toolName(AgentDocumentsIdentifier, AgentDocumentsApiName.listDocuments),
    );
    expect(Object.keys(createDocumentTool!.function.parameters.properties).sort()).toEqual([
      'content',
      'title',
    ]);
    expect(Object.keys(listDocumentsTool!.function.parameters.properties)).toEqual([]);
  });

  // `builtin-skills` is an always-on builtin, so it reaches the tool set without
  // ever appearing in the owner's `toolGrants`. Its opt-in is the SKILL list:
  // the gate derives a synthetic tool grant from `skillGrants`, then narrows it
  // to the two read APIs. Regression for the bug where the tool was simply
  // absent from the allowlist and every skill-driven shared agent broke.
  const buildSkillsToolSet = () => {
    const toolSet = buildToolSet([
      {
        apis: Object.values(SkillsApiName).map((name) => ({ name })),
        identifier: SkillsIdentifier,
      },
    ]);
    toolSet.manifestMap[SkillsIdentifier] = SkillsManifest;
    toolSet.tools = generateToolsFromManifest(SkillsManifest);
    return toolSet;
  };

  it('keeps builtin-skills with only its read APIs once the owner grants any skill', () => {
    const toolSet = buildSkillsToolSet();

    applyShareGateToToolSet(toolSet, buildGate({ skillGrants: ['pdf-report'] }));

    const manifest = toolSet.manifestMap[SkillsIdentifier];
    expect(manifest.api.map((api) => api.name).sort()).toEqual(
      [SkillsApiName.activateSkill, SkillsApiName.readReference].sort(),
    );
    // The rewritten role must replace the full one: the original documents a
    // runCommand/execScript decision tree for APIs that are no longer callable.
    expect(manifest.systemRole).toBe(skillsAgentShareSystemPrompt);
    expect(manifest.systemRole).not.toContain('execScript');
    expect(toolSet.enabledToolIds).toContain(SkillsIdentifier);
    expect(toolSet.tools!.map((tool: any) => tool.function.name).sort()).toEqual(
      [
        toolName(SkillsIdentifier, SkillsApiName.activateSkill),
        toolName(SkillsIdentifier, SkillsApiName.readReference),
      ].sort(),
    );
  });

  it('drops builtin-skills entirely when the owner revoked every skill', () => {
    const toolSet = buildSkillsToolSet();

    applyShareGateToToolSet(toolSet, buildGate({ skillGrants: [] }));

    expect(toolSet.manifestMap[SkillsIdentifier]).toBeUndefined();
    expect(toolSet.enabledToolIds).toEqual([]);
    expect(toolSet.tools).toEqual([]);
  });

  it('drops builtin-skills on a share that grants nothing at all', () => {
    const toolSet = buildSkillsToolSet();

    applyShareGateToToolSet(toolSet, buildGate());

    expect(toolSet.manifestMap[SkillsIdentifier]).toBeUndefined();
    expect(toolSet.enabledToolIds).toEqual([]);
  });

  it('does not let an ordinary tool grant turn builtin-skills on', () => {
    // The skill list is the only opt-in. Granting some unrelated tool says
    // nothing about skills, so the Skills tool stays out of the visitor's set.
    const toolSet = buildSkillsToolSet();

    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ identifier: 'web-search' }] }));

    expect(toolSet.manifestMap[SkillsIdentifier]).toBeUndefined();
    expect(toolSet.enabledToolIds).toEqual([]);
  });

  it('preserves the restricted Agent Documents schema for a per-API grant', () => {
    const toolSet = buildToolSet([
      {
        apis: Object.values(AgentDocumentsApiName).map((name) => ({ name })),
        identifier: AgentDocumentsIdentifier,
      },
    ]);
    toolSet.manifestMap[AgentDocumentsIdentifier] = AgentDocumentsManifest;
    toolSet.tools = generateToolsFromManifest(AgentDocumentsManifest);

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [
          {
            apis: [AgentDocumentsApiName.createDocument],
            identifier: AgentDocumentsIdentifier,
          },
        ],
      }),
    );

    const manifest = toolSet.manifestMap[AgentDocumentsIdentifier];
    expect(manifest.api.map((api) => api.name)).toEqual([AgentDocumentsApiName.createDocument]);
    expect(manifest.meta?.description).toBe(
      'Use documents isolated to the current shared-agent topic.',
    );
    expect(manifest.systemRole).toBeUndefined();
    expect(Object.keys(manifest.api[0].parameters.properties).sort()).toEqual(['content', 'title']);
    expect(toolSet.tools).toHaveLength(1);
    expect(Object.keys(toolSet.tools![0].function.parameters.properties).sort()).toEqual([
      'content',
      'title',
    ]);
  });

  // Share runs honor the visitor's own approval mode, so granting a tool
  // grants its normal approval flow: intervention-gated APIs stay offered
  // WITH their config intact, which is what makes the runtime park them for
  // the visitor's approval instead of auto-running them.
  it('keeps intervention-gated apis and their humanIntervention config', () => {
    const toolSet = buildToolSet([
      {
        apis: [
          { name: 'safe' },
          { humanIntervention: 'required', name: 'needsApproval' },
          { humanIntervention: 'always', name: 'alwaysAsks' },
          { humanIntervention: { type: 'dynamic' }, name: 'maybeAsks' },
        ],
        identifier: CalculatorIdentifier,
      },
    ]);
    (toolSet.manifestMap[CalculatorIdentifier] as any).humanIntervention = 'required';

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ identifier: CalculatorIdentifier }] }),
    );

    const manifest = toolSet.manifestMap[CalculatorIdentifier] as any;
    expect(manifest.humanIntervention).toBe('required');
    expect(manifest.api.map((api: any) => [api.name, api.humanIntervention])).toEqual([
      ['safe', undefined],
      ['needsApproval', 'required'],
      ['alwaysAsks', 'always'],
      ['maybeAsks', { type: 'dynamic' }],
    ]);
    expect(toolSet.tools).toHaveLength(4);
  });

  it('keeps a required-intervention API on a non-builtin (MCP/connector) manifest', () => {
    // Mirrors `buildConnectorManifests.ts`: a connector tool with the
    // `needs_approval` permission maps to `humanIntervention: 'required'`.
    // The config must survive so the visitor is asked before it runs.
    const toolSet = buildToolSet([
      {
        apis: [{ name: 'listRepos' }, { humanIntervention: 'required', name: 'deleteRepo' }],
        identifier: 'mcp-github',
        type: 'mcp',
      },
    ]);

    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ identifier: 'mcp-github' }] }));

    expect(
      toolSet.manifestMap['mcp-github'].api.map((api: any) => [api.name, api.humanIntervention]),
    ).toEqual([
      ['listRepos', undefined],
      ['deleteRepo', 'required'],
    ]);
  });

  it('narrows a per-API grant on a non-builtin (MCP) manifest, matching the real `____<type>`-suffixed generated name', () => {
    const toolSet = buildToolSet([
      {
        apis: [{ name: 'listRepos' }, { name: 'deleteRepo' }],
        identifier: 'mcp-github',
        type: 'mcp',
      },
    ]);
    toolSet.manifestMap['mcp-github'].systemRole =
      'Use listRepos and deleteRepo for repository operations.';

    // The grant in `shareConfig.toolGrants` names the RAW api name, independent
    // of whatever `ToolNameResolver.generate` does for the WIRE tool-call name
    // — the third `____mcp` segment only ever appears on the generated
    // dispatch name asserted below, never on the grant itself.
    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ apis: ['listRepos'], identifier: 'mcp-github' }] }),
    );

    expect(toolSet.manifestMap['mcp-github'].api.map((api) => api.name)).toEqual(['listRepos']);
    expect(toolSet.manifestMap['mcp-github'].systemRole).toBeUndefined();
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName('mcp-github', 'listRepos', 'mcp'),
    ]);
  });

  it('narrows a per-API grant on an MCP manifest whose blocked API name is long/non-ASCII enough to be MD5-hashed', () => {
    // `ToolNameResolver.generate` hashes the API segment once the raw name
    // would push the generated tool-call name past the provider length cap,
    // and hashes on invalid characters regardless of length — both common
    // for server-controlled MCP API names, unlike a builtin's small fixed
    // API surface. A strip that slices `identifier.length + SEPARATOR.length`
    // off the generated name (instead of regenerating it) would recover
    // garbage here and fail to match either API, leaving the blocked one
    // reachable.
    const longApiName = 'a'.repeat(80);
    const nonAsciiApiName = '删除仓库';
    const toolSet = buildToolSet([
      {
        apis: [{ name: longApiName }, { name: nonAsciiApiName }],
        identifier: 'mcp-github',
        type: 'mcp',
      },
    ]);

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ apis: [longApiName], identifier: 'mcp-github' }] }),
    );

    expect(toolSet.manifestMap['mcp-github'].api.map((api) => api.name)).toEqual([longApiName]);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName('mcp-github', longApiName, 'mcp'),
    ]);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).not.toContain(
      toolName('mcp-github', nonAsciiApiName, 'mcp'),
    );
  });

  // `ToolNameResolver.generate` hashes the IDENTIFIER segment too — on
  // invalid characters unconditionally, and on length once the api segment
  // alone is not enough to fit under the cap. A prune that decides "belongs
  // to this identifier" by comparing the generated name's first segment
  // against the raw identifier never matches such a tool and silently keeps
  // every entry — failing OPEN for exactly the MCP connectors whose
  // identifiers are server-supplied and unconstrained.
  it('narrows a per-API grant on an MCP manifest whose IDENTIFIER is non-ASCII and therefore MD5-hashed', () => {
    const identifier = '中文连接器';
    const toolSet = buildToolSet([
      { apis: [{ name: 'listRepos' }, { name: 'deleteRepo' }], identifier, type: 'mcp' },
    ]);

    // Sanity: the generated name must NOT start with the literal identifier,
    // otherwise this test would not exercise the hashed path.
    expect(toolName(identifier, 'listRepos', 'mcp').startsWith(identifier)).toBe(false);

    applyShareGateToToolSet(
      toolSet,
      buildGate({ toolGrants: [{ apis: ['listRepos'], identifier }] }),
    );

    expect(toolSet.manifestMap[identifier].api.map((api) => api.name)).toEqual(['listRepos']);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName(identifier, 'listRepos', 'mcp'),
    ]);
  });

  it('narrows a per-API grant on an MCP manifest whose IDENTIFIER is long enough to be MD5-hashed', () => {
    const identifier = 'x'.repeat(70);
    const apiName = 'y'.repeat(20);
    const toolSet = buildToolSet([
      { apis: [{ name: apiName }, { name: 'deleteRepo' }], identifier, type: 'mcp' },
    ]);

    expect(toolName(identifier, apiName, 'mcp').startsWith(identifier)).toBe(false);

    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ apis: [apiName], identifier }] }));

    expect(toolSet.manifestMap[identifier].api.map((api) => api.name)).toEqual([apiName]);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName(identifier, apiName, 'mcp'),
    ]);
  });

  it('drops an MCP tool entirely (dropToolFromSet) even when its IDENTIFIER segment is MD5-hashed', () => {
    const identifier = '中文连接器';
    const toolSet = buildToolSet([
      { apis: [{ name: 'listRepos' }], identifier, type: 'mcp' },
      { apis: [{ name: 'listRepos' }], identifier: 'mcp-gitlab', type: 'mcp' },
    ]);

    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ identifier: 'mcp-gitlab' }] }));

    expect(toolSet.manifestMap[identifier]).toBeUndefined();
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName('mcp-gitlab', 'listRepos', 'mcp'),
    ]);
  });

  it('drops an MCP tool identifier entirely (dropToolFromSet) without leaving stray generated-name entries behind', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: 'listRepos' }], identifier: 'mcp-github', type: 'mcp' },
      { apis: [{ name: 'listRepos' }], identifier: 'mcp-gitlab', type: 'mcp' },
    ]);

    // `mcp-github` gets no grant at all; `mcp-gitlab` does, and must survive
    // untouched — proves `dropToolFromSet`'s identifier-prefix match isn't
    // accidentally over- or under-matching once a third `____mcp` segment is
    // in play.
    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ identifier: 'mcp-gitlab' }] }));

    expect(toolSet.manifestMap['mcp-github']).toBeUndefined();
    expect(toolSet.manifestMap['mcp-gitlab']).toBeDefined();
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName('mcp-gitlab', 'listRepos', 'mcp'),
    ]);
  });
});

describe('applyShareGateToToolSet — lobe-activator', () => {
  /**
   * An agent-mode run as discovery leaves it: the activator and one granted
   * tool are enabled, the rest only sit in `manifestMap` waiting to be
   * activated — including tools the share never granted.
   */
  const buildActivatorToolSet = () => {
    const toolSet = buildToolSet([
      { apis: [{ name: ActivatorApiName.activateTools }], identifier: LobeActivatorIdentifier },
      { apis: [{ name: 'createIssue' }], identifier: 'mcp-github', type: 'mcp' },
      { apis: [{ name: 'calculate' }], identifier: CalculatorIdentifier },
      { apis: [{ name: 'searchAgent' }], identifier: AgentManagementIdentifier },
      { apis: [{ name: 'readSecrets' }], identifier: 'mcp-private', type: 'mcp' },
    ]);
    toolSet.enabledToolIds.splice(
      0,
      toolSet.enabledToolIds.length,
      LobeActivatorIdentifier,
      'mcp-github',
    );
    toolSet.activatableToolIds.splice(0, toolSet.activatableToolIds.length);
    return toolSet;
  };

  it('keeps the activator and shows it only granted tools to activate', () => {
    const toolSet = buildActivatorToolSet();

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ identifier: 'mcp-github' }, { identifier: CalculatorIdentifier }],
      }),
    );

    expect(toolSet.enabledToolIds).toEqual([LobeActivatorIdentifier, 'mcp-github']);
    expect(Object.keys(toolSet.manifestMap).sort()).toEqual(
      [CalculatorIdentifier, LobeActivatorIdentifier, 'mcp-github'].sort(),
    );
    // `<available_tools>` is rendered from this exact difference: the
    // creator's other tools contribute neither a name nor a description.
    const discovery = buildToolDiscoveryConfig(toolSet as any, toolSet.enabledToolIds);
    expect(discovery?.availableTools.map((tool) => tool.identifier)).toEqual([
      CalculatorIdentifier,
    ]);
  });

  it('keeps the activator schema to activateTools', () => {
    const toolSet = buildActivatorToolSet();

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ identifier: LobeActivatorIdentifier }, { identifier: CalculatorIdentifier }],
      }),
    );

    expect(toolSet.manifestMap[LobeActivatorIdentifier].api.map((api) => api.name)).toEqual([
      ActivatorApiName.activateTools,
    ]);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toContain(
      toolName(LobeActivatorIdentifier, ActivatorApiName.activateTools),
    );
  });

  it('pins the share-visitor system prompt on a kept activator', () => {
    const toolSet = buildActivatorToolSet();
    toolSet.manifestMap[LobeActivatorIdentifier].systemRole = activatorSystemPrompt;

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ identifier: 'mcp-github' }, { identifier: CalculatorIdentifier }],
      }),
    );

    const { systemRole } = toolSet.manifestMap[LobeActivatorIdentifier];
    expect(systemRole).toBe(getActivatorSystemPromptForShareVisitor({ withSkills: false }));
    // Both are denied to visitors, so the prompt must not send the model there.
    expect(systemRole).not.toContain('builtin-skill-store');
    expect(systemRole).not.toContain('lobe-creds');
    // A tool-only share has no `builtin-skills`, so no `activateSkill` either.
    expect(systemRole).not.toContain('activateSkill');
  });

  it('keeps the activateSkill guidance when the share grants skills', () => {
    const toolSet = buildToolSet([
      { apis: [{ name: ActivatorApiName.activateTools }], identifier: LobeActivatorIdentifier },
      { apis: [{ name: 'activateSkill' }], identifier: SkillsIdentifier },
      { apis: [{ name: 'calculate' }], identifier: CalculatorIdentifier },
    ]);
    toolSet.enabledToolIds.splice(
      0,
      toolSet.enabledToolIds.length,
      LobeActivatorIdentifier,
      SkillsIdentifier,
    );
    toolSet.activatableToolIds.splice(0, toolSet.activatableToolIds.length);

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        skillGrants: ['pdf-report'],
        toolGrants: [{ identifier: CalculatorIdentifier }],
      }),
    );

    expect(toolSet.manifestMap[SkillsIdentifier]).toBeDefined();
    expect(toolSet.manifestMap[LobeActivatorIdentifier].systemRole).toBe(
      getActivatorSystemPromptForShareVisitor({ withSkills: true }),
    );
  });

  it('drops the activator when the only tool left was restored from an earlier activation', () => {
    // Next visitor turn after activating Calculator: `AgentRuntimeService`
    // restores it from `activatableToolIds`, so `<available_tools>` is empty.
    const toolSet = buildActivatorToolSet();
    toolSet.activatableToolIds.push(CalculatorIdentifier);

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ identifier: 'mcp-github' }, { identifier: CalculatorIdentifier }],
      }),
    );

    expect(toolSet.manifestMap[LobeActivatorIdentifier]).toBeUndefined();
    expect(toolSet.enabledToolIds).toEqual(['mcp-github']);
    expect(toolSet.activatableToolIds).toEqual([CalculatorIdentifier]);
  });

  it('drops the activator when every granted tool is already enabled', () => {
    const toolSet = buildActivatorToolSet();

    applyShareGateToToolSet(toolSet, buildGate({ toolGrants: [{ identifier: 'mcp-github' }] }));

    expect(toolSet.manifestMap[LobeActivatorIdentifier]).toBeUndefined();
    expect(toolSet.enabledToolIds).toEqual(['mcp-github']);
    expect(toolSet.tools!.map((tool: any) => tool.function.name)).toEqual([
      toolName('mcp-github', 'createIssue', 'mcp'),
    ]);
  });

  it('drops the activator when the only grant left to activate is one the allowlist denies', () => {
    const toolSet = buildActivatorToolSet();

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ identifier: 'mcp-github' }, { identifier: AgentManagementIdentifier }],
      }),
    );

    expect(toolSet.manifestMap[LobeActivatorIdentifier]).toBeUndefined();
    expect(toolSet.manifestMap[AgentManagementIdentifier]).toBeUndefined();
  });

  it('keeps the activator for a device-only grant so Computer Use can be turned on', () => {
    // Computer Use is discoverable, not enabled: the visitor model reaches it
    // only through the activator, even when the share picks no other tool.
    const toolSet = buildActivatorToolSet();
    toolSet.manifestMap[AuvIdentifier] = { api: [], identifier: AuvIdentifier } as any;

    applyShareGateToToolSet(toolSet, { ...buildGate(), canUseDevice: true });

    expect(toolSet.enabledToolIds).toEqual([LobeActivatorIdentifier]);
    expect(Object.keys(toolSet.manifestMap).sort()).toEqual(
      [AuvIdentifier, LobeActivatorIdentifier].sort(),
    );
  });

  it('drops the activator on a share that grants no tool', () => {
    const toolSet = buildActivatorToolSet();

    applyShareGateToToolSet(toolSet, buildGate({ skillGrants: ['pdf-report'] }));

    expect(toolSet.manifestMap[LobeActivatorIdentifier]).toBeUndefined();
    expect(toolSet.enabledToolIds).toEqual([]);
  });

  it('prunes historical activations of tools the share does not grant', () => {
    // `operationPrep` feeds activations restored from history in as
    // `activatableToolIds`; `AgentRuntimeService` restores only what survives.
    const toolSet = buildActivatorToolSet();
    toolSet.activatableToolIds.push(CalculatorIdentifier, AgentManagementIdentifier, 'mcp-private');

    applyShareGateToToolSet(
      toolSet,
      buildGate({
        toolGrants: [{ identifier: 'mcp-github' }, { identifier: CalculatorIdentifier }],
      }),
    );

    expect(toolSet.activatableToolIds).toEqual([CalculatorIdentifier]);
  });
});
