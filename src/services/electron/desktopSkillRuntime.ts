import type { ExecScriptActivatedSkill } from '@lobechat/builtin-tool-skills';

import { agentSkillService } from '@/services/skill';

import { localFileService } from './localFileService';

const canMaterializeZip = (skill?: {
  content?: string | null;
  resources?: Record<string, unknown> | null;
  zipFileHash?: string | null;
}) =>
  Boolean(
    skill?.zipFileHash ||
    skill?.content ||
    (skill?.resources && Object.keys(skill.resources).length > 0),
  );

class DesktopSkillRuntimeService {
  private async prepareSkillDirectoryForSkill(skill?: {
    content?: string | null;
    id: string;
    name: string;
    resources?: Record<string, unknown> | null;
    zipFileHash?: string | null;
  }) {
    if (!canMaterializeZip(skill) || !skill) return undefined;

    const zipUrl = await agentSkillService.getZipUrl(skill.id);
    const zipHash = zipUrl.zipHash ?? skill.zipFileHash;
    if (!zipUrl.url || !zipHash) return undefined;

    const prepared = await localFileService.prepareSkillDirectory({
      url: zipUrl.url,
      zipHash,
    });

    if (!prepared.success) {
      throw new Error(prepared.error || `Failed to prepare local skill directory: ${skill.name}`);
    }

    return prepared.extractedDir;
  }

  private async resolveSkill(params: { id?: string; name?: string }) {
    const skillById = params.id ? await agentSkillService.getById(params.id) : undefined;
    return skillById ?? (params.name ? await agentSkillService.getByName(params.name) : undefined);
  }

  async resolveExecutionDirectory(
    activatedSkills?: ExecScriptActivatedSkill[],
  ): Promise<string | undefined> {
    if (!activatedSkills?.length) return undefined;

    // Walk from the most recent activation and use the first one that
    // resolves to a packaged (zip-backed) DB skill — id-less filesystem/
    // builtin activations never resolve here and must not shadow a packaged
    // skill activated before/after them. Mirrors the server exec paths'
    // "last resolvable skill wins the cwd" semantics.
    for (const activated of [...activatedSkills].reverse()) {
      const skill = await this.resolveSkill({ id: activated.id, name: activated.name });
      if (!canMaterializeZip(skill)) continue;

      return this.prepareSkillDirectoryForSkill(skill);
    }

    return undefined;
  }

  async resolveReferenceFullPath(params: {
    path: string;
    skillId?: string;
    skillName?: string;
  }): Promise<string | undefined> {
    const skill = await this.resolveSkill({ id: params.skillId, name: params.skillName });
    if (!canMaterializeZip(skill) || !skill) return undefined;

    const zipUrl = await agentSkillService.getZipUrl(skill.id);
    const zipHash = zipUrl.zipHash ?? skill.zipFileHash;
    if (!zipUrl.url || !zipHash) return undefined;

    const resolved = await localFileService.resolveSkillResourcePath({
      path: params.path,
      url: zipUrl.url,
      zipHash,
    });

    if (!resolved.success) {
      throw new Error(
        resolved.error || `Failed to resolve skill resource path: ${skill.name}/${params.path}`,
      );
    }

    return resolved.fullPath;
  }
}

export const desktopSkillRuntimeService = new DesktopSkillRuntimeService();
