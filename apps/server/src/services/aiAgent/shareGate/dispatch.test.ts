import { ActivatorApiName, LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import {
  AgentDocumentsApiName,
  AgentDocumentsIdentifier,
  LibraryKnowledgeApiName,
} from '@lobechat/builtin-tool-agent-documents';
import { AgentManagementIdentifier } from '@lobechat/builtin-tool-agent-management';
import { BrowserIdentifier } from '@lobechat/builtin-tool-browser';
import { CalculatorIdentifier } from '@lobechat/builtin-tool-calculator';
import {
  KnowledgeBaseApiName,
  KnowledgeBaseIdentifier,
} from '@lobechat/builtin-tool-knowledge-base';
import { LobeAgentApiName, LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { MemoryApiName, MemoryIdentifier } from '@lobechat/builtin-tool-memory';
import { RemoteDeviceIdentifier } from '@lobechat/builtin-tool-remote-device';
import {
  LegacySkillsIdentifier,
  SkillsApiName,
  SkillsIdentifier,
} from '@lobechat/builtin-tool-skills';
import {
  AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS,
  AGENT_SHARE_NO_DATA_GRANT_BUILTIN_IDENTIFIERS,
  builtinTools,
} from '@lobechat/builtin-tools';
import { describe, expect, it } from 'vitest';

import { isShareBlockedBuiltinDispatch, isShareBlockedDataToolCall } from '.';

describe('AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS', () => {
  it('only names identifiers that exist in the real builtin registry', () => {
    const registered = new Set(builtinTools.map((tool) => tool.identifier));

    for (const identifier of AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS) {
      expect(registered.has(identifier), `${identifier} is not a registered builtin`).toBe(true);
    }
  });

  it('does not allowlist the confirmed creator-data leak tools', () => {
    for (const identifier of [
      AgentManagementIdentifier,
      'lobe-local-system',
      'lobe-creds',
      'lobe-task',
    ]) {
      expect(AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS.has(identifier)).toBe(false);
    }
  });

  // `lobe-cloud-sandbox` is allowlisted despite its general-purpose reach: a
  // share visitor's run gets an isolated per-topic sandbox session with no
  // `lh` CLI JWT shim, so it cannot mint or exfiltrate the creator's
  // credentials — see the allowed-builtins section of `README.md`.
  it('allowlists lobe-cloud-sandbox now that visitor runs get a credential-free sandbox session', () => {
    expect(AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS.has('lobe-cloud-sandbox')).toBe(true);
  });

  it('allowlists video generation but still requires the owner grant to dispatch it', () => {
    expect(AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS.has('builtin-video-generation')).toBe(true);
    expect(isShareBlockedBuiltinDispatch({}, 'builtin-video-generation', 'generateVideo')).toBe(
      true,
    );
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: 'builtin-video-generation' }] },
        'builtin-video-generation',
        'generateVideo',
      ),
    ).toBe(false);
  });
});

/**
 * The owner-facing share settings tool picker renders this set as permanently
 * unavailable. If a grant here is ever relaxed server-side without updating
 * the exported set, the UI would start offering a toggle the gate still
 * ignores — so pin the two together.
 */
describe('AGENT_SHARE_NO_DATA_GRANT_BUILTIN_IDENTIFIERS', () => {
  const maximalPermissions = {
    allowReadMemory: true,
    knowledgeBaseIds: ['kb1'],
    // `builtin-skills` has its own opt-in — the skill list, not `toolGrants` — so
    // "maximal" has to name a skill or the tool reads as unconditionally
    // blocked and lands in this set by accident.
    skillGrants: ['pdf-report'],
    toolGrants: [{ identifier: AgentDocumentsIdentifier }],
  };

  it('names only allowlisted identifiers', () => {
    for (const identifier of AGENT_SHARE_NO_DATA_GRANT_BUILTIN_IDENTIFIERS) {
      expect(AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS.has(identifier)).toBe(true);
    }
  });

  it('matches exactly the allowlisted identifiers blocked under maximal permissions', () => {
    // `readOnlyApiName` stands in for any API: an unconditional `none` grant
    // blocks the identifier before the per-API rules are ever consulted.
    const blockedUnderMaximalPermissions = [...AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS].filter(
      (identifier) => isShareBlockedDataToolCall(maximalPermissions, identifier, 'readOnlyApiName'),
    );

    expect(new Set(blockedUnderMaximalPermissions)).toEqual(
      AGENT_SHARE_NO_DATA_GRANT_BUILTIN_IDENTIFIERS,
    );
  });

  it('excludes memory, whose grant is conditional on allowReadMemory', () => {
    expect(AGENT_SHARE_NO_DATA_GRANT_BUILTIN_IDENTIFIERS.has(MemoryIdentifier)).toBe(false);
  });

  it('excludes Agent Documents, whose grant enables only share-scoped authoring APIs', () => {
    expect(AGENT_SHARE_NO_DATA_GRANT_BUILTIN_IDENTIFIERS.has(AgentDocumentsIdentifier)).toBe(false);
  });
});

describe('isShareBlockedDataToolCall', () => {
  it('lets non-builtin identifiers through untouched', () => {
    expect(isShareBlockedDataToolCall({}, 'mcp-github', 'anything')).toBe(false);
  });

  it('default-denies any builtin outside the allowlist', () => {
    expect(isShareBlockedDataToolCall({}, AgentManagementIdentifier, 'searchAgent')).toBe(true);
  });

  it('allows an allowlisted builtin with no data rule', () => {
    expect(isShareBlockedDataToolCall({}, CalculatorIdentifier, 'calculate')).toBe(false);
  });

  describe('memory', () => {
    it('blocks every api without allowReadMemory', () => {
      expect(isShareBlockedDataToolCall({}, MemoryIdentifier, MemoryApiName.searchUserMemory)).toBe(
        true,
      );
    });

    it('allows reads but never writes with allowReadMemory', () => {
      const permissions = { allowReadMemory: true };

      expect(
        isShareBlockedDataToolCall(permissions, MemoryIdentifier, MemoryApiName.searchUserMemory),
      ).toBe(false);
      expect(
        isShareBlockedDataToolCall(permissions, MemoryIdentifier, MemoryApiName.addContextMemory),
      ).toBe(true);
    });
  });

  it('keeps Agent Documents closed by default, then allows only its scoped authoring APIs', () => {
    expect(
      isShareBlockedDataToolCall({}, AgentDocumentsIdentifier, AgentDocumentsApiName.listDocuments),
    ).toBe(true);

    const permissions = { toolGrants: [{ identifier: AgentDocumentsIdentifier }] };
    for (const apiName of [
      AgentDocumentsApiName.createDocument,
      AgentDocumentsApiName.readDocument,
      AgentDocumentsApiName.listDocuments,
      AgentDocumentsApiName.modifyNodes,
      AgentDocumentsApiName.replaceDocumentContent,
      AgentDocumentsApiName.renameDocument,
    ]) {
      expect(isShareBlockedDataToolCall(permissions, AgentDocumentsIdentifier, apiName)).toBe(
        false,
      );
    }
    for (const apiName of [
      AgentDocumentsApiName.copyDocument,
      AgentDocumentsApiName.removeDocument,
      AgentDocumentsApiName.updateLoadRule,
    ]) {
      expect(isShareBlockedDataToolCall(permissions, AgentDocumentsIdentifier, apiName)).toBe(true);
    }
  });

  it('blocks knowledge base outright (no grant exists)', () => {
    expect(
      isShareBlockedDataToolCall(
        { allowReadMemory: true, knowledgeBaseIds: ['kb1'] },
        KnowledgeBaseIdentifier,
        KnowledgeBaseApiName.viewKnowledgeBase,
        { id: 'kb1' },
      ),
    ).toBe(true);
  });
});

// Dispatch-time full gate, asserted against the REAL manifests: a call that
// bypassed assembly must clear the master allowlist, the owner's
// toolGrants picker, sub-agent dispatch, and the data-tool rules — in that
// order, all fail-closed. `humanIntervention` is not a dispatch rule: the
// runtime parks those calls for the visitor's approval first.
describe('isShareBlockedBuiltinDispatch', () => {
  it('blocks an allowlisted builtin the owner did not enable', () => {
    expect(isShareBlockedBuiltinDispatch({}, CalculatorIdentifier, 'evalExpression')).toBe(true);
  });

  it('decides device builtins by the share device grant alone, not toolGrants', () => {
    for (const identifier of [BrowserIdentifier, LocalSystemIdentifier]) {
      expect(
        isShareBlockedBuiltinDispatch({ toolGrants: [{ identifier }] }, identifier, 'anyApi'),
      ).toBe(true);
      expect(isShareBlockedBuiltinDispatch({ canUseDevice: true }, identifier, 'anyApi')).toBe(
        false,
      );
      expect(isShareBlockedDataToolCall({ canUseDevice: true }, identifier, 'anyApi')).toBe(false);
      expect(isShareBlockedDataToolCall({}, identifier, 'anyApi')).toBe(true);
    }
  });

  // The visitor runs on the device the Agent's execution environment routes
  // to; the picker would let the visitor's model switch to the creator's
  // other machines.
  it('blocks the remote-device picker even under the share device grant', () => {
    for (const apiName of ['listOnlineDevices', 'activateDevice']) {
      expect(
        isShareBlockedBuiltinDispatch({ canUseDevice: true }, RemoteDeviceIdentifier, apiName),
      ).toBe(true);
    }
  });

  it('passes an enabled builtin with no intervention semantics', () => {
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: LobeAgentIdentifier }] },
        LobeAgentIdentifier,
        LobeAgentApiName.analyzeMedia,
      ),
    ).toBe(false);
  });

  it('passes an approved intervention-gated API on an enabled tool', () => {
    for (const apiName of [LobeAgentApiName.createPlan, LobeAgentApiName.askUserQuestion]) {
      expect(
        isShareBlockedBuiltinDispatch(
          { toolGrants: [{ identifier: LobeAgentIdentifier }] },
          LobeAgentIdentifier,
          apiName,
        ),
      ).toBe(false);
    }
  });

  it('blocks sub-agent dispatch even on an enabled tool with no intervention config', () => {
    // callSubAgent carries no humanIntervention, so neither the approval
    // flow nor the data-tool rules would catch it — and the child run it
    // spawns does not inherit the parent's shareGate. Must be blocked by its
    // dedicated dispatch rule.
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: LobeAgentIdentifier }] },
        LobeAgentIdentifier,
        LobeAgentApiName.callSubAgent,
      ),
    ).toBe(true);
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: LobeAgentIdentifier }] },
        LobeAgentIdentifier,
        LobeAgentApiName.cancelSubAgent,
      ),
    ).toBe(true);
  });

  it('still applies the data-tool rules after the enable check', () => {
    const enabled = { toolGrants: [{ identifier: MemoryIdentifier }] };

    expect(
      isShareBlockedBuiltinDispatch(enabled, MemoryIdentifier, MemoryApiName.searchUserMemory),
    ).toBe(true);
    expect(
      isShareBlockedBuiltinDispatch(
        { ...enabled, allowReadMemory: true },
        MemoryIdentifier,
        MemoryApiName.searchUserMemory,
      ),
    ).toBe(false);
    expect(
      isShareBlockedBuiltinDispatch(
        { ...enabled, allowReadMemory: true },
        MemoryIdentifier,
        MemoryApiName.addContextMemory,
      ),
    ).toBe(true);
  });

  it('blocks every knowledge-base API of the merged documents tool, even when it is granted', () => {
    const enabled = { toolGrants: [{ identifier: AgentDocumentsIdentifier }] };

    for (const apiName of Object.values(LibraryKnowledgeApiName))
      expect(isShareBlockedBuiltinDispatch(enabled, AgentDocumentsIdentifier, apiName)).toBe(true);
  });

  it('allows granted Agent Documents authoring APIs but blocks destructive and policy APIs', () => {
    const enabled = { toolGrants: [{ identifier: AgentDocumentsIdentifier }] };

    expect(
      isShareBlockedBuiltinDispatch(
        enabled,
        AgentDocumentsIdentifier,
        AgentDocumentsApiName.createDocument,
      ),
    ).toBe(false);
    expect(
      isShareBlockedBuiltinDispatch(
        enabled,
        AgentDocumentsIdentifier,
        AgentDocumentsApiName.renameDocument,
      ),
    ).toBe(false);
    expect(
      isShareBlockedBuiltinDispatch(
        enabled,
        AgentDocumentsIdentifier,
        AgentDocumentsApiName.removeDocument,
      ),
    ).toBe(true);
    expect(
      isShareBlockedBuiltinDispatch(
        enabled,
        AgentDocumentsIdentifier,
        AgentDocumentsApiName.updateLoadRule,
      ),
    ).toBe(true);
  });

  it('allows the two Skills read APIs but blocks the exec-class and export ones', () => {
    const enabled = { skillGrants: ['pdf-report'] };

    for (const apiName of [SkillsApiName.activateSkill, SkillsApiName.readReference]) {
      expect(isShareBlockedBuiltinDispatch(enabled, SkillsIdentifier, apiName)).toBe(false);
    }
    // runCommand/execScript run arbitrary code on the creator's account and
    // exportFile writes to the creator's file store — all three are phase-2
    // work, gated here rather than merely omitted from the assembled manifest.
    for (const apiName of [
      SkillsApiName.runCommand,
      SkillsApiName.execScript,
      SkillsApiName.exportFile,
    ]) {
      expect(isShareBlockedBuiltinDispatch(enabled, SkillsIdentifier, apiName)).toBe(true);
    }
  });

  it('denies a visitor createSkill / updateSkill even when skills are granted', () => {
    // Skill authoring would publish new versions of the shared agent's skills
    // under the creator's account. No share grant opens it: not the skill
    // list, not a toolset-level or per-API tool grant naming the skills tool.
    const permissionsList = [
      { skillGrants: ['pdf-report'] },
      { skillGrants: ['pdf-report'], toolGrants: [{ identifier: SkillsIdentifier }] },
      {
        skillGrants: ['pdf-report'],
        toolGrants: [
          {
            apis: [SkillsApiName.createSkill, SkillsApiName.updateSkill],
            identifier: SkillsIdentifier,
          },
        ],
      },
    ];

    for (const permissions of permissionsList) {
      for (const identifier of [SkillsIdentifier, LegacySkillsIdentifier]) {
        for (const apiName of [
          SkillsApiName.createSkill,
          SkillsApiName.updateSkill,
          SkillsApiName.getSkill,
          SkillsApiName.listSkills,
        ]) {
          expect(
            isShareBlockedBuiltinDispatch(permissions, identifier, apiName, {
              body: 'x',
              description: 'x',
              name: 'pdf-report',
            }),
            `${identifier}:${apiName}`,
          ).toBe(true);
          expect(isShareBlockedDataToolCall(permissions, identifier, apiName)).toBe(true);
        }
      }
    }
  });

  it('gates calls persisted under the legacy skills identifier like the current one', () => {
    const enabled = { skillGrants: ['pdf-report'] };

    expect(
      isShareBlockedBuiltinDispatch(enabled, LegacySkillsIdentifier, SkillsApiName.activateSkill),
    ).toBe(false);
    for (const apiName of [SkillsApiName.runCommand, SkillsApiName.execScript]) {
      expect(isShareBlockedBuiltinDispatch(enabled, LegacySkillsIdentifier, apiName)).toBe(true);
    }
    expect(
      isShareBlockedBuiltinDispatch({}, LegacySkillsIdentifier, SkillsApiName.activateSkill),
    ).toBe(true);
  });

  it('blocks every Skills API when the owner revoked or never granted a skill', () => {
    // A tool grant is included on purpose: `toolGrants` never authorizes a
    // skill, so it cannot unblock these APIs either.
    for (const permissions of [{}, { skillGrants: [] }, { toolGrants: [{ identifier: 'x' }] }]) {
      expect(
        isShareBlockedBuiltinDispatch(permissions, SkillsIdentifier, SkillsApiName.activateSkill),
      ).toBe(true);
    }
  });

  it('ignores non-builtin identifiers entirely', () => {
    expect(isShareBlockedBuiltinDispatch({}, 'some-mcp-server', 'anything')).toBe(false);
  });

  it('blocks a builtin outside the master allowlist regardless of enablement', () => {
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: AgentManagementIdentifier }] },
        AgentManagementIdentifier,
        'searchAgent',
      ),
    ).toBe(true);
  });

  it('a per-API grant grants only the named API, not the whole identifier', () => {
    const enabled = {
      toolGrants: [{ apis: [LobeAgentApiName.analyzeMedia], identifier: LobeAgentIdentifier }],
    };

    expect(
      isShareBlockedBuiltinDispatch(enabled, LobeAgentIdentifier, LobeAgentApiName.analyzeMedia),
    ).toBe(false);
    // updatePlan carries no intervention config either, so only the picker's
    // per-API scoping is what blocks it here.
    expect(
      isShareBlockedBuiltinDispatch(enabled, LobeAgentIdentifier, LobeAgentApiName.updatePlan),
    ).toBe(true);
  });
});

describe('isShareBlockedBuiltinDispatch — lobe-activator', () => {
  it('allows activateTools once the share grants any tool', () => {
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: CalculatorIdentifier }] },
        LobeActivatorIdentifier,
        ActivatorApiName.activateTools,
      ),
    ).toBe(false);
  });

  it('blocks the activator on a share that grants no tool', () => {
    expect(
      isShareBlockedBuiltinDispatch({}, LobeActivatorIdentifier, ActivatorApiName.activateTools),
    ).toBe(true);
    expect(
      isShareBlockedBuiltinDispatch(
        { skillGrants: ['pdf-report'] },
        LobeActivatorIdentifier,
        ActivatorApiName.activateTools,
      ),
    ).toBe(true);
  });

  it('blocks the runtime-only activateSkill method even under a stored toolset-level entry', () => {
    expect(
      isShareBlockedBuiltinDispatch(
        { toolGrants: [{ identifier: LobeActivatorIdentifier }, { identifier: 'mcp-github' }] },
        LobeActivatorIdentifier,
        ActivatorApiName.activateSkill,
      ),
    ).toBe(true);
  });

  it('still blocks an ungranted builtin called after an activation in the same run', () => {
    // Activation only changes what the model is offered. The call itself is
    // re-checked against the share grant at dispatch.
    const permissions = { toolGrants: [{ identifier: CalculatorIdentifier }] };

    expect(
      isShareBlockedBuiltinDispatch(
        permissions,
        LobeActivatorIdentifier,
        ActivatorApiName.activateTools,
      ),
    ).toBe(false);
    expect(
      isShareBlockedBuiltinDispatch(
        permissions,
        LobeAgentIdentifier,
        LobeAgentApiName.analyzeMedia,
      ),
    ).toBe(true);
    expect(
      isShareBlockedBuiltinDispatch(permissions, AgentManagementIdentifier, 'searchAgent'),
    ).toBe(true);
  });
});
