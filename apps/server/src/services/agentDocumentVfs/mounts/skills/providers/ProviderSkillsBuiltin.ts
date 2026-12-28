import { builtinSkills } from '@lobechat/builtin-skills';
import type { BuiltinSkill } from '@lobechat/types';

import { AgentDocumentVfsError } from '@/server/services/agentDocumentVfs/errors';
import { loadBusinessConnectorSkills } from '@/server/services/businessConnectorSkills';

import type { SkillMountProvider, SkillMountProviderRequest } from '../SkillMount';
import type { SkillMountNode } from '../types';
import {
  buildReadonlyNamespaceRootNode,
  listReadonlySkillChildren,
  listReadonlySkillRootNodes,
  resolveReadonlySkillNode,
} from './ProviderSkillsReadonly';

export class ProviderSkillsBuiltin implements SkillMountProvider {
  // No device gating on purpose: the VFS is a read-only file view of skill
  // content, so device-only skills (agent-browser) stay browsable here —
  // executability gating lives in the runtime entry points (SkillEngine /
  // skills / activator). Business connector skills are builtins at runtime,
  // so their content is browsable here too, except one the user may not open:
  // a file view would hand out its text without even asking the model.
  private async loadSkills(): Promise<BuiltinSkill[]> {
    // A failed business load still leaves the builtin skills browsable.
    const business = await loadBusinessConnectorSkills().catch(() => []);
    return [...builtinSkills, ...business.filter((skill) => !skill.contentPrivate)];
  }

  async get(input: SkillMountProviderRequest): Promise<SkillMountNode> {
    if (!input.resolvedPath.skillName) {
      return buildReadonlyNamespaceRootNode('builtin');
    }

    const skill = (await this.loadSkills()).find(
      (item) => item.identifier === input.resolvedPath.skillName,
    );

    if (!skill) {
      throw new AgentDocumentVfsError(
        `Builtin skill "${input.resolvedPath.skillName}" not found`,
        'NOT_FOUND',
      );
    }

    if (input.resolvedPath.filePath === 'SKILL.md') {
      return resolveReadonlySkillNode({
        content: skill.content,
        namespace: 'builtin',
        path: input.resolvedPath.filePath,
        skill,
      });
    }

    const resource = input.resolvedPath.filePath
      ? skill.resources?.[input.resolvedPath.filePath]
      : undefined;

    return resolveReadonlySkillNode({
      content: resource?.content,
      namespace: 'builtin',
      path: input.resolvedPath.filePath,
      skill,
    });
  }

  async list(input: SkillMountProviderRequest): Promise<SkillMountNode[]> {
    if (!input.resolvedPath.skillName) {
      return listReadonlySkillRootNodes('builtin', await this.loadSkills());
    }

    const skill = (await this.loadSkills()).find(
      (item) => item.identifier === input.resolvedPath.skillName,
    );

    if (!skill) {
      throw new AgentDocumentVfsError(
        `Builtin skill "${input.resolvedPath.skillName}" not found`,
        'NOT_FOUND',
      );
    }

    return listReadonlySkillChildren('builtin', skill, input.resolvedPath.filePath);
  }
}
