// Label utilities for Brain-Hand MCP proxy tools (`mcp__lobe_cc__read_file`,
// `edit_file`, `run_command`, …).
//
// Kept free of React / @lobehub/ui / lucide imports so `toolDisplayNames.ts`
// can turn wire tool names into localized labels without dragging UI components
// into non-React code paths.

import { ClaudeCodeApiName } from '../../types';

export const HAND_MCP_PREFIX = 'mcp__lobe_cc__';

export interface HandMcpToolDescriptor {
  /** Native Claude Code apiName when a direct equivalent exists (e.g. `Read`). */
  claudeApiName?: ClaudeCodeApiName;
  /** Key in chat locale files under `workflow.toolDisplayName.*`. */
  displayNameKey?: string;
  /** Default English fallback used when chat i18n keys are unavailable. */
  fallback: { running: string; settled: string };
  /** Matching `builtins.lobe-cloud-sandbox.apiName.*` key for plugin i18n. */
  sandboxApiName: string;
}

const HAND_MCP_TOOLS: Record<string, HandMcpToolDescriptor> = {
  edit_file: {
    claudeApiName: ClaudeCodeApiName.Edit,
    displayNameKey: 'workflow.toolDisplayName.editLocalFile',
    fallback: { running: 'Editing a file', settled: 'Edited a file' },
    sandboxApiName: 'editFile',
  },
  execute_code: {
    displayNameKey: 'workflow.toolDisplayName.executeCode',
    fallback: { running: 'Executing code', settled: 'Executed code' },
    sandboxApiName: 'executeCode',
  },
  export_file: {
    fallback: { running: 'Exporting file', settled: 'Exported file' },
    sandboxApiName: 'exportFile',
  },
  get_command_output: {
    displayNameKey: 'workflow.toolDisplayName.getCommandOutput',
    fallback: { running: 'Reading command output', settled: 'Read command output' },
    sandboxApiName: 'getCommandOutput',
  },
  glob_files: {
    claudeApiName: ClaudeCodeApiName.Glob,
    displayNameKey: 'workflow.toolDisplayName.globLocalFiles',
    fallback: { running: 'Searching files', settled: 'Searched files' },
    sandboxApiName: 'globFiles',
  },
  grep_content: {
    claudeApiName: ClaudeCodeApiName.Grep,
    displayNameKey: 'workflow.toolDisplayName.grepContent',
    fallback: { running: 'Searching content', settled: 'Searched content' },
    sandboxApiName: 'grepContent',
  },
  kill_command: {
    displayNameKey: 'workflow.toolDisplayName.killCommand',
    fallback: { running: 'Stopping a command', settled: 'Stopped a command' },
    sandboxApiName: 'killCommand',
  },
  list_files: {
    displayNameKey: 'workflow.toolDisplayName.listLocalFiles',
    fallback: { running: 'Listing files', settled: 'Listed files' },
    sandboxApiName: 'listFiles',
  },
  move_files: {
    displayNameKey: 'workflow.toolDisplayName.moveLocalFiles',
    fallback: { running: 'Moving files', settled: 'Moved files' },
    sandboxApiName: 'moveFiles',
  },
  read_file: {
    claudeApiName: ClaudeCodeApiName.Read,
    displayNameKey: 'workflow.toolDisplayName.readLocalFile',
    fallback: { running: 'Reading a file', settled: 'Read a file' },
    sandboxApiName: 'readFile',
  },
  run_command: {
    claudeApiName: ClaudeCodeApiName.Bash,
    displayNameKey: 'workflow.toolDisplayName.runCommand',
    fallback: { running: 'Running a command', settled: 'Ran a command' },
    sandboxApiName: 'runCommand',
  },
  search_files: {
    displayNameKey: 'workflow.toolDisplayName.searchLocalFiles',
    fallback: { running: 'Searching files', settled: 'Searched files' },
    sandboxApiName: 'searchFiles',
  },
  write_file: {
    claudeApiName: ClaudeCodeApiName.Write,
    displayNameKey: 'workflow.toolDisplayName.writeLocalFile',
    fallback: { running: 'Writing a file', settled: 'Wrote a file' },
    sandboxApiName: 'writeFile',
  },
};

export const parseHandMcpTool = (apiName: string): HandMcpToolDescriptor | undefined => {
  if (!apiName.startsWith(HAND_MCP_PREFIX)) return undefined;
  return HAND_MCP_TOOLS[apiName.slice(HAND_MCP_PREFIX.length)];
};

/**
 * Resolves the localized `plugin` namespace action label for a Hand MCP tool
 * (reusing `builtins.claude-code.apiName.*` for the 6 core tools and
 * `builtins.lobe-cloud-sandbox.apiName.*` for the remaining sandbox tools).
 */
export const resolveHandMcpBuiltinLabel = (
  apiName: string,
  translate: (key: string) => string,
): string => {
  const tool = parseHandMcpTool(apiName);
  if (!tool) return '';

  if (tool.claudeApiName) {
    const label = translate(`builtins.claude-code.apiName.${tool.claudeApiName}`);
    if (label) return label;
  }

  return translate(`builtins.lobe-cloud-sandbox.apiName.${tool.sandboxApiName}`);
};
