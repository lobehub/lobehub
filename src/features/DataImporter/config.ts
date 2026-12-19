import { type ImportPgDataStructure } from '@/types/export';

export type ConfigFileParseResult =
  | { data: ImportPgDataStructure; success: true }
  | { error: string; reason?: 'unsupportedFormat'; success: false };

export const parseConfigFile = async (file: File): Promise<ConfigFileParseResult> => {
  const text = await file.text();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    console.error(error);
    return {
      error: error instanceof Error ? error.message : String(error),
      success: false,
    };
  }

  // The preview reads `data.data` as a table map, so a file without it (e.g. an old
  // `LobeChat-config` export) must be rejected here instead of crashing the page.
  const tables = (parsed as Partial<ImportPgDataStructure> | null)?.data;
  if (typeof tables !== 'object' || tables === null || Array.isArray(tables)) {
    return {
      error: 'Unsupported export format: missing "data" object',
      reason: 'unsupportedFormat',
      success: false,
    };
  }

  return { data: parsed as ImportPgDataStructure, success: true };
};
