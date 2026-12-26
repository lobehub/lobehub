import { describe, expect, it, vi } from 'vitest';

import { importSkillPackage, NEEDS_OVERWRITE } from './importSkillPackage';

const trpcError = (code: string) => Object.assign(new Error(code), { data: { code } });
const imported = { skill: { name: 'check-user-quota' }, status: 'updated' } as never;

describe('importSkillPackage', () => {
  it('asks for confirmation instead of failing when the name is already installed', async () => {
    const importZip = vi.fn().mockRejectedValue(trpcError('CONFLICT'));

    await expect(importSkillPackage(importZip, { zipFileId: 'f1' })).resolves.toBe(NEEDS_OVERWRITE);
  });

  it('passes the confirmed overwrite through and returns the result', async () => {
    const importZip = vi.fn().mockResolvedValue(imported);

    await expect(importSkillPackage(importZip, { overwrite: true, zipFileId: 'f1' })).resolves.toBe(
      imported,
    );
    expect(importZip).toHaveBeenCalledWith({ overwrite: true, zipFileId: 'f1' });
  });

  it('does not ask again when a confirmed overwrite still conflicts', async () => {
    const importZip = vi.fn().mockRejectedValue(trpcError('CONFLICT'));

    await expect(
      importSkillPackage(importZip, { overwrite: true, zipFileId: 'f1' }),
    ).rejects.toThrow('CONFLICT');
  });

  it('lets other failures through, such as a skill the user may not replace', async () => {
    const importZip = vi.fn().mockRejectedValue(trpcError('FORBIDDEN'));

    await expect(importSkillPackage(importZip, { zipFileId: 'f1' })).rejects.toThrow('FORBIDDEN');
  });
});
