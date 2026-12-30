import { beforeEach, describe, expect, it, vi } from 'vitest';

import { desktopSkillRuntimeService } from '@/services/electron/desktopSkillRuntime';

const {
  getByIdMock,
  getByNameMock,
  getZipUrlMock,
  prepareSkillDirectoryMock,
  resolveSkillResourcePathMock,
} = vi.hoisted(() => ({
  getByIdMock: vi.fn(),
  getByNameMock: vi.fn(),
  getZipUrlMock: vi.fn(),
  prepareSkillDirectoryMock: vi.fn(),
  resolveSkillResourcePathMock: vi.fn(),
}));

vi.mock('@/services/skill', () => ({
  agentSkillService: {
    getById: getByIdMock,
    getByName: getByNameMock,
    getZipUrl: getZipUrlMock,
  },
}));

vi.mock('@/services/electron/localFileService', () => ({
  localFileService: {
    prepareSkillDirectory: prepareSkillDirectoryMock,
    resolveSkillResourcePath: resolveSkillResourcePathMock,
  },
}));

describe('desktopSkillRuntimeService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should resolve an extracted directory from activated skills', async () => {
    getByIdMock.mockResolvedValue({
      id: 'skill-1',
      name: 'demo-skill',
      zipFileHash: 'zip-hash-1',
    });
    getZipUrlMock.mockResolvedValue({
      name: 'demo-skill',
      url: 'https://example.com/demo-skill.zip',
    });
    prepareSkillDirectoryMock.mockResolvedValue({
      extractedDir: '/tmp/demo-skill',
      success: true,
      zipPath: '/tmp/demo-skill.zip',
    });

    const result = await desktopSkillRuntimeService.resolveExecutionDirectory([
      { id: 'skill-1', name: 'demo-skill' },
    ]);

    expect(getByIdMock).toHaveBeenCalledWith('skill-1');
    expect(getZipUrlMock).toHaveBeenCalledWith('skill-1');
    expect(prepareSkillDirectoryMock).toHaveBeenCalledWith({
      url: 'https://example.com/demo-skill.zip',
      zipHash: 'zip-hash-1',
    });
    expect(result).toBe('/tmp/demo-skill');
  });

  it('should fall back to skill name when config id is not a persisted skill id', async () => {
    getByIdMock.mockResolvedValue(undefined);
    getByNameMock.mockResolvedValue({
      id: 'skill-1',
      name: 'demo-skill',
      zipFileHash: 'zip-hash-1',
    });
    getZipUrlMock.mockResolvedValue({
      name: 'demo-skill',
      url: 'https://example.com/demo-skill.zip',
    });
    prepareSkillDirectoryMock.mockResolvedValue({
      extractedDir: '/tmp/demo-skill',
      success: true,
      zipPath: '/tmp/demo-skill.zip',
    });

    const result = await desktopSkillRuntimeService.resolveExecutionDirectory([
      { id: 'lobe-skills-run-0', name: 'demo-skill' },
    ]);

    expect(getByIdMock).toHaveBeenCalledWith('lobe-skills-run-0');
    expect(getByNameMock).toHaveBeenCalledWith('demo-skill');
    expect(getZipUrlMock).toHaveBeenCalledWith('skill-1');
    expect(result).toBe('/tmp/demo-skill');
  });

  // id-less builtin/filesystem activations reach the desktop runtime since the
  // shared extractor keeps them — they never resolve to a packaged skill and
  // must not shadow one activated before/after them (last resolvable wins).
  it('should skip id-less unresolvable activations and use the last packaged skill', async () => {
    getByIdMock.mockResolvedValue({
      id: 'skill-1',
      name: 'demo-skill',
      zipFileHash: 'zip-hash-1',
    });
    getByNameMock.mockResolvedValue(undefined);
    getZipUrlMock.mockResolvedValue({
      name: 'demo-skill',
      url: 'https://example.com/demo-skill.zip',
    });
    prepareSkillDirectoryMock.mockResolvedValue({
      extractedDir: '/tmp/demo-skill',
      success: true,
      zipPath: '/tmp/demo-skill.zip',
    });

    const result = await desktopSkillRuntimeService.resolveExecutionDirectory([
      { name: 'builtin-skill' },
      { id: 'skill-1', name: 'demo-skill' },
      { name: 'project-skill' },
    ]);

    expect(getByNameMock).toHaveBeenCalledWith('project-skill');
    expect(getByIdMock).toHaveBeenCalledWith('skill-1');
    expect(result).toBe('/tmp/demo-skill');
    // The walk stops at the packaged skill — earlier activations are not resolved.
    expect(getByNameMock).not.toHaveBeenCalledWith('builtin-skill');
  });

  it('should prepare the most recently activated packaged skill when several resolve', async () => {
    getByIdMock.mockImplementation(async (id: string) =>
      id === 'skill-1'
        ? { id: 'skill-1', name: 'first-skill', zipFileHash: 'zip-hash-1' }
        : { id: 'skill-2', name: 'second-skill', zipFileHash: 'zip-hash-2' },
    );
    getZipUrlMock.mockResolvedValue({
      name: 'second-skill',
      url: 'https://example.com/second-skill.zip',
    });
    prepareSkillDirectoryMock.mockResolvedValue({
      extractedDir: '/tmp/second-skill',
      success: true,
      zipPath: '/tmp/second-skill.zip',
    });

    const result = await desktopSkillRuntimeService.resolveExecutionDirectory([
      { id: 'skill-1', name: 'first-skill' },
      { id: 'skill-2', name: 'second-skill' },
    ]);

    expect(getZipUrlMock).toHaveBeenCalledWith('skill-2');
    expect(result).toBe('/tmp/second-skill');
  });

  it('should return undefined when the skill has no packaged zip and no content', async () => {
    getByIdMock.mockResolvedValue({
      id: 'skill-1',
      name: 'demo-skill',
      zipFileHash: null,
    });

    const result = await desktopSkillRuntimeService.resolveExecutionDirectory([
      { id: 'skill-1', name: 'demo-skill' },
    ]);

    expect(getZipUrlMock).not.toHaveBeenCalled();
    expect(prepareSkillDirectoryMock).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
  });

  it('should lazily materialize zip when a skill has content/resources but no zipFileHash yet', async () => {
    getByIdMock.mockResolvedValue({
      content: 'Run script',
      id: 'skill-1',
      name: 'demo-skill',
      resources: { 'scripts/run.py': { fileHash: 'abc', size: 10 } },
      zipFileHash: null,
    });
    getZipUrlMock.mockResolvedValue({
      name: 'demo-skill',
      url: 'https://example.com/lazy-demo.zip',
      zipHash: 'lazy-zip-hash',
    });
    prepareSkillDirectoryMock.mockResolvedValue({
      extractedDir: '/tmp/lazy-demo',
      success: true,
      zipPath: '/tmp/lazy-demo.zip',
    });

    const result = await desktopSkillRuntimeService.resolveExecutionDirectory([
      { id: 'skill-1', name: 'demo-skill' },
    ]);

    expect(getZipUrlMock).toHaveBeenCalledWith('skill-1');
    expect(prepareSkillDirectoryMock).toHaveBeenCalledWith({
      url: 'https://example.com/lazy-demo.zip',
      zipHash: 'lazy-zip-hash',
    });
    expect(result).toBe('/tmp/lazy-demo');
  });

  it('should resolve the full local path for a referenced skill resource', async () => {
    getByNameMock.mockResolvedValue({
      id: 'skill-1',
      name: 'demo-skill',
      zipFileHash: 'zip-hash-1',
    });
    getZipUrlMock.mockResolvedValue({
      name: 'demo-skill',
      url: 'https://example.com/demo-skill.zip',
    });
    resolveSkillResourcePathMock.mockResolvedValue({
      fullPath: '/tmp/demo-skill/docs/bazi.py',
      success: true,
      zipPath: '/tmp/demo-skill.zip',
    });

    const result = await desktopSkillRuntimeService.resolveReferenceFullPath({
      path: 'docs/bazi.py',
      skillName: 'demo-skill',
    });

    expect(resolveSkillResourcePathMock).toHaveBeenCalledWith({
      path: 'docs/bazi.py',
      url: 'https://example.com/demo-skill.zip',
      zipHash: 'zip-hash-1',
    });
    expect(result).toBe('/tmp/demo-skill/docs/bazi.py');
  });
});
