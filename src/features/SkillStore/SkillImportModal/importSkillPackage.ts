import type { ImportZipInput, SkillImportResult } from '@lobechat/types';

import { isTrpcErrorCode } from '@/utils/trpcError';

/** The package names an installed skill; replacing it needs the user's confirmation. */
export const NEEDS_OVERWRITE = Symbol('needsOverwrite');

/**
 * Import an uploaded package. A first attempt that collides with an installed
 * skill of the same name resolves to `NEEDS_OVERWRITE` instead of failing, so
 * the caller can ask, as saving over a file of the same name would.
 */
export const importSkillPackage = async (
  importZip: (input: ImportZipInput) => Promise<SkillImportResult | undefined>,
  input: ImportZipInput,
) => {
  try {
    return await importZip(input);
  } catch (error) {
    if (!input.overwrite && isTrpcErrorCode(error, 'CONFLICT')) return NEEDS_OVERWRITE;
    throw error;
  }
};
