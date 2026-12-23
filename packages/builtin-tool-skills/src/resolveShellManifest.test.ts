import { describe, expect, it } from 'vitest';

import { SkillsManifest } from './manifest';
import { resolveSkillsManifest } from './resolveManifest';
import { resolveSkillsRestrictedManifest } from './resolveRestrictedManifest';
import { resolveSkillsShellManifest } from './resolveShellManifest';
import { AGENT_SHARE_SKILL_API_NAMES, SKILL_AUTHORING_API_NAMES, SkillsApiName } from './types';

const authoringApis = [
  SkillsApiName.listSkills,
  SkillsApiName.getSkill,
  SkillsApiName.createSkill,
  SkillsApiName.updateSkill,
];

const apiNames = (manifest: { api: { name: string }[] } | undefined) =>
  manifest?.api.map(({ name }) => name);

describe('resolveSkillsShellManifest', () => {
  it('keeps the sandbox shell, file export and authoring, and drops the APIs that need a skill', () => {
    const shell = resolveSkillsShellManifest(SkillsManifest)!;

    expect(apiNames(shell)).toEqual([
      SkillsApiName.runCommand,
      SkillsApiName.getCommandOutput,
      SkillsApiName.exportFile,
      ...authoringApis,
    ]);
    expect(shell.identifier).toBe(SkillsManifest.identifier);
  });

  it('describes only the offered APIs and keeps the sandbox workspace placeholder', () => {
    const { systemRole } = resolveSkillsShellManifest(SkillsManifest)!;

    expect(systemRole).toContain('**runCommand**');
    expect(systemRole).toContain('**exportFile**');
    expect(systemRole).toContain('**getCommandOutput**');
    expect(systemRole).toContain('{{sandbox_workspace}}');
    expect(systemRole).not.toContain('activateSkill');
    expect(systemRole).not.toContain('readReference');
    expect(systemRole).not.toContain('execScript');
    // A run without skills can still write its first one.
    expect(systemRole).toContain('<skill_authoring>');
    expect(systemRole).toContain('**createSkill**');
  });

  it('carries over what the execution environment resolved', () => {
    const resolved = resolveSkillsManifest({
      executionEnv: 'device-unrouted',
      executionEnvUnroutedReason: 'bound-device-offline',
    })!;
    const shell = resolveSkillsShellManifest(resolved)!;

    expect(shell.api.find(({ name }) => name === SkillsApiName.runCommand)?.description).toMatch(
      /^Fallback execution environment/,
    );
    expect(shell.systemRole).toContain(
      '<execution_environment>\nBound device offline; shell commands execute in the cloud sandbox this run.\n</execution_environment>',
    );
  });

  it('keeps only exportFile in page scope, without the runCommand instructions', () => {
    const shell = resolveSkillsShellManifest(resolveSkillsManifest({ scope: 'page' })!)!;

    expect(apiNames(shell)).toEqual([SkillsApiName.exportFile, ...authoringApis]);
    expect(shell.systemRole).not.toContain('runCommand');
    expect(shell.systemRole).not.toContain('{{sandbox_workspace}}');
  });

  it('keeps an approval-gated file export on remote devices even without a skill', () => {
    const shell = resolveSkillsShellManifest(resolveSkillsManifest({ executionEnv: 'device' })!);
    expect(apiNames(shell)).toEqual([SkillsApiName.exportFile, ...authoringApis]);
    expect(shell?.api[0].humanIntervention).toBe('required');
    expect(shell?.systemRole).toContain('Download URL');
    expect(shell?.systemRole).toContain('<skill_authoring>');
    expect(shell?.systemRole).not.toContain('isolated cloud sandbox');
  });

  it('keeps only authoring on the desktop-local surface, without cloud export', () => {
    const shell = resolveSkillsShellManifest(resolveSkillsManifest({ executionEnv: 'local' })!)!;

    expect(apiNames(shell)).toEqual(authoringApis);
    expect(shell.systemRole).toContain('<skill_authoring>');
    expect(shell.systemRole).not.toContain('exportFile');
    expect(shell.systemRole).not.toContain('cloud sandbox');
  });

  it('has nothing to offer on the Agent Share surface', () => {
    const shared = resolveSkillsRestrictedManifest({
      allowedApiNames: [...AGENT_SHARE_SKILL_API_NAMES],
      restriction: 'agentShare',
    })!;

    expect(resolveSkillsShellManifest(shared)).toBeUndefined();
    expect([...SKILL_AUTHORING_API_NAMES].some((name) => apiNames(shared)?.includes(name))).toBe(
      false,
    );
  });
});
