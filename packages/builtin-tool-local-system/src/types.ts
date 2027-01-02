import type {
  LocalFileItem,
  LocalMoveFilesResultItem,
  LocalReadFileResult,
} from '@lobechat/electron-client-ipc';

// Re-export shared state types from @lobechat/tool-runtime
export type {
  EditFileState as EditLocalFileState,
  ExecuteCodeLanguage,
  ExecuteCodeState,
  GlobFilesState,
  GrepContentState,
  RunCommandState,
} from '@lobechat/tool-runtime';

export const LocalSystemIdentifier = 'lobe-local-system';

export const LocalSystemApiName = {
  editFile: 'editFile',
  executeCode: 'executeCode',
  getCommandOutput: 'getCommandOutput',
  globFiles: 'globFiles',
  grepContent: 'grepContent',
  killCommand: 'killCommand',
  listFiles: 'listFiles',
  moveFiles: 'moveFiles',
  readFile: 'readFile',
  runCommand: 'runCommand',
  searchFiles: 'searchFiles',
  writeFile: 'writeFile',
} as const;

/**
 * Calls that models are no longer offered: the shell does the same, and each
 * declaration costs tokens in every request. They still run, for the tools that
 * external agents get from LobeHub, for skills that list their files, and for a
 * run that was offered them before an update.
 */
export const RETIRED_LOCAL_SYSTEM_APIS = [
  LocalSystemApiName.executeCode,
  LocalSystemApiName.globFiles,
  LocalSystemApiName.moveFiles,
] as const;

export interface FileResult {
  contentType?: string;
  createdTime: Date;
  isDirectory: boolean;
  lastAccessTime: Date;
  metadata?: {
    [key: string]: any;
  };
  modifiedTime: Date;
  name: string;
  path: string;
  size: number;
  type: string;
}

// ==================== Local-System-Specific State Types ====================

export interface LocalFileSearchState {
  /** Search engine used (e.g., 'mdfind', 'fd', 'find', 'fast-glob') */
  engine?: string;
  /** Resolved search directory after scope resolution */
  resolvedPath?: string;
  searchResults: LocalFileItem[];
}

export interface LocalFileListState {
  listResults: LocalFileItem[];
  totalCount: number;
}

export interface LocalReadFileState {
  fileContent: LocalReadFileResult;
}

export interface LocalReadFilesState {
  filesContent: LocalReadFileResult[];
}

export interface LocalMoveFilesState {
  error?: string;
  results: LocalMoveFilesResultItem[];
  successCount: number;
  totalCount: number;
}

export interface LocalRenameFileState {
  error?: string;
  newPath: string;
  oldPath: string;
  success: boolean;
}
