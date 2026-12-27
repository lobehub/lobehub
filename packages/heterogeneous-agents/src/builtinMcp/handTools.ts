import type { HeteroHandToolsMode } from '@lobechat/types';
import { z } from 'zod';

import { ASK_USER_MCP_SERVER_NAME } from '../askUser/constants';
import type { McpExtraTool, McpToolResult } from './LobeBuiltinMcpServer';
import type { LobeHubToolPort } from './lobehubTools';
import { loadToolImages } from './toolImages';

/**
 * MCP tool timeout for Brain-Hand runs: outlasts the 600s max shell wait of
 * `run_command` / `get_command_output` so the model reads the tool's timeout
 * result rather than Claude Code killing the MCP call early.
 */
export const HAND_MCP_TOOL_TIMEOUT_MS = 660_000;

export interface HandMcpToolSpec {
  /** Builtin tool manifest API name routed through `aiAgent.heteroToolExec`. */
  apiName: string;
  description: string;
  /** Builtin tool identifier (`lobe-local-system` or `lobe-cloud-sandbox`). */
  identifier: 'lobe-cloud-sandbox' | 'lobe-local-system';
  inputSchema: z.ZodRawShape;
  /** MCP-facing tool name (Claude Code sees `mcp__lobe_cc__<name>`). */
  name: string;
  /** Read-only hand tools safe to pre-allow across permission modes. */
  readOnly?: boolean;
  title: string;
}

const LOCAL_SYSTEM_ID = 'lobe-local-system' as const;
const CLOUD_SANDBOX_ID = 'lobe-cloud-sandbox' as const;

export const HAND_MCP_LOCAL_SYSTEM_TOOLS: readonly HandMcpToolSpec[] = [
  {
    apiName: 'readFile',
    description:
      'Read text/document files (source code, txt/md/json/pdf/docx/etc.) or local image files (PNG/JPEG/GIF/WebP) on the user execution device. For a local image path, call read_file directly so the image is returned as a visual block you can inspect. Never convert images to base64 via shell.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      loc: z
        .array(z.number())
        .optional()
        .describe(
          'Optional [startLine, endLine] 0-based end-exclusive line range (default [0, 1000]).',
        ),
      path: z.string().describe('Absolute or workspace-relative file path to read.'),
    },
    name: 'read_file',
    readOnly: true,
    title: 'Read file',
  },
  {
    apiName: 'writeFile',
    description:
      'Write content to a file on the execution device, creating it or overwriting existing content.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      content: z.string().describe('Full file content to write.'),
      path: z.string().describe('Absolute or workspace-relative file path to write.'),
    },
    name: 'write_file',
    title: 'Write file',
  },
  {
    apiName: 'editFile',
    description:
      'Perform exact string replacements in a file on the execution device. Read the file first. old_string must match uniquely unless replace_all is true.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      file_path: z.string().describe('Absolute or workspace-relative path to the file to modify.'),
      new_string: z.string().describe('Replacement text (must differ from old_string).'),
      old_string: z.string().describe('Exact text to replace.'),
      replace_all: z
        .boolean()
        .optional()
        .describe('Replace every occurrence of old_string (default false).'),
    },
    name: 'edit_file',
    title: 'Edit file',
  },
  {
    apiName: 'moveFiles',
    description: 'Move or rename one or more files or directories on the execution device.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      items: z
        .array(
          z.object({
            newPath: z.string().describe('Target path.'),
            oldPath: z.string().describe('Current path.'),
          }),
        )
        .describe('Move/rename operations to perform.'),
    },
    name: 'move_files',
    title: 'Move files',
  },
  {
    apiName: 'searchFiles',
    description:
      'Search for files within the workspace on the execution device by keywords and optional filters.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      contentContains: z.string().optional().describe('File content must contain this string.'),
      createdAfter: z.string().optional().describe('ISO 8601 lower bound on creation time.'),
      createdBefore: z.string().optional().describe('ISO 8601 upper bound on creation time.'),
      exclude: z.array(z.string()).optional().describe('Paths to exclude.'),
      fileTypes: z.array(z.string()).optional().describe('File types to include.'),
      keywords: z.string().describe('Search keywords or partial filenames.'),
      limit: z.number().optional().describe('Maximum results to return.'),
      modifiedAfter: z.string().optional().describe('ISO 8601 lower bound on modification time.'),
      modifiedBefore: z.string().optional().describe('ISO 8601 upper bound on modification time.'),
      scope: z.string().optional().describe('Directory scope (defaults to workspace directory).'),
      sortBy: z.enum(['name', 'date', 'size']).optional(),
      sortDirection: z.enum(['asc', 'desc']).optional(),
    },
    name: 'search_files',
    readOnly: true,
    title: 'Search files',
  },
  {
    apiName: 'globFiles',
    description: 'Find files matching a glob pattern on the execution device (e.g. "src/**/*.ts").',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      limit: z.number().optional().describe('Maximum matches to collect.'),
      pattern: z.string().describe('Glob pattern to match files against.'),
      scope: z.string().optional().describe('Base directory (defaults to workspace directory).'),
    },
    name: 'glob_files',
    readOnly: true,
    title: 'Glob files',
  },
  {
    apiName: 'grepContent',
    description: 'Search file contents with regex patterns on the execution device.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      '-A': z.number().optional().describe('Lines after each match (output_mode: "content").'),
      '-B': z.number().optional().describe('Lines before each match (output_mode: "content").'),
      '-C': z.number().optional().describe('Context lines around match (output_mode: "content").'),
      '-i': z.boolean().optional().describe('Case-insensitive search.'),
      '-n': z.boolean().optional().describe('Show line numbers (output_mode: "content").'),
      'glob': z.string().optional().describe('Glob filter for filenames.'),
      'head_limit': z.number().optional().describe('Limit output to first N results.'),
      'multiline': z.boolean().optional().describe('Enable multiline matching.'),
      'output_mode': z.enum(['content', 'files_with_matches', 'count']).optional(),
      'pattern': z.string().describe('Regular expression pattern to search for.'),
      'scope': z.string().optional().describe('Directory scope (defaults to workspace directory).'),
      'type': z.string().optional().describe('File type filter (e.g. "ts", "py", "rust").'),
    },
    name: 'grep_content',
    readOnly: true,
    title: 'Grep content',
  },
  {
    apiName: 'runCommand',
    description:
      'Execute a shell command on the execution device and return output collected during the wait window (default 60s, max 600s). If still running, returns shell_id for get_command_output or kill_command.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      command: z.string().describe('Shell command to execute.'),
      description: z.string().describe('Brief active-voice description of what the command does.'),
      env: z
        .record(z.string(), z.string())
        .optional()
        .describe('Optional non-secret environment variables.'),
      run_in_background: z
        .boolean()
        .optional()
        .describe('Start in background and return shell_id.'),
      timeout: z.number().optional().describe('Wait window in ms (default 60000, max 600000).'),
    },
    name: 'run_command',
    title: 'Run command',
  },
  {
    apiName: 'getCommandOutput',
    description:
      'Wait for and retrieve output from a running or completed background command on the execution device.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      filter: z.string().optional().describe('Optional regex filter for output lines.'),
      shell_id: z.string().describe('Background shell ID returned by run_command.'),
      timeout: z.number().optional().describe('Wait window in ms (default 60000, max 600000).'),
    },
    name: 'get_command_output',
    readOnly: true,
    title: 'Get command output',
  },
  {
    apiName: 'killCommand',
    description: 'Terminate a running background shell command on the execution device.',
    identifier: LOCAL_SYSTEM_ID,
    inputSchema: {
      shell_id: z.string().describe('Background shell ID to terminate.'),
    },
    name: 'kill_command',
    title: 'Kill command',
  },
];

export const HAND_MCP_CLOUD_SANDBOX_TOOLS: readonly HandMcpToolSpec[] = [
  {
    apiName: 'readFile',
    description:
      'Read text files or image files (PNG/JPEG/GIF/WebP) in the cloud sandbox. For images, call read_file directly so the image is returned as a visual block.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      endLine: z.number().optional().describe('End line number (1-based, inclusive).'),
      path: z.string().describe('File path to read in the sandbox.'),
      startLine: z.number().optional().describe('Start line number (1-based).'),
    },
    name: 'read_file',
    readOnly: true,
    title: 'Read file',
  },
  {
    apiName: 'writeFile',
    description: 'Write content to a file in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      content: z.string().describe('Full file content to write.'),
      createDirectories: z
        .boolean()
        .optional()
        .describe('Create parent directories if they do not exist.'),
      path: z.string().describe('File path in the sandbox.'),
    },
    name: 'write_file',
    title: 'Write file',
  },
  {
    apiName: 'editFile',
    description: 'Perform exact string replacement in a file in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      all: z.boolean().optional().describe('Replace all occurrences (default false).'),
      path: z.string().describe('Absolute path to the file in the sandbox.'),
      replace: z.string().describe('Replacement text.'),
      search: z.string().describe('Exact text to search for.'),
    },
    name: 'edit_file',
    title: 'Edit file',
  },
  {
    apiName: 'moveFiles',
    description: 'Move or rename files/directories in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      operations: z
        .array(
          z.object({
            destination: z.string().describe('Target path.'),
            source: z.string().describe('Current path.'),
          }),
        )
        .describe('Move operations to perform.'),
    },
    name: 'move_files',
    title: 'Move files',
  },
  {
    apiName: 'listFiles',
    description: 'List files and folders in a directory in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      directoryPath: z.string().describe('Directory path to list.'),
    },
    name: 'list_files',
    readOnly: true,
    title: 'List files',
  },
  {
    apiName: 'searchFiles',
    description: 'Search for files in the cloud sandbox by keyword and filters.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      directory: z.string().describe('Directory to search in.'),
      fileType: z.string().optional().describe('File type or extension filter.'),
      keyword: z.string().optional().describe('Filename keyword filter.'),
      modifiedAfter: z.string().optional().describe('ISO date lower bound.'),
      modifiedBefore: z.string().optional().describe('ISO date upper bound.'),
    },
    name: 'search_files',
    readOnly: true,
    title: 'Search files',
  },
  {
    apiName: 'globFiles',
    description: 'Find files matching a glob pattern in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      directory: z.string().optional().describe('Base directory (defaults to working directory).'),
      pattern: z.string().describe('Glob pattern to match.'),
    },
    name: 'glob_files',
    readOnly: true,
    title: 'Glob files',
  },
  {
    apiName: 'grepContent',
    description: 'Search file contents with regex in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      directory: z.string().describe('Directory to search in.'),
      filePattern: z.string().optional().describe('Filename pattern filter (e.g. "*.ts").'),
      pattern: z.string().describe('Regular expression pattern.'),
      recursive: z.boolean().optional().describe('Search recursively (default true).'),
    },
    name: 'grep_content',
    readOnly: true,
    title: 'Grep content',
  },
  {
    apiName: 'runCommand',
    description: 'Execute a shell command in the cloud sandbox and return its output.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      background: z.boolean().optional().describe('Run in background and return commandId.'),
      command: z.string().describe('Shell command to execute.'),
      description: z.string().describe('Brief description of what the command does.'),
      timeout: z.number().optional().describe('Timeout in ms (default 120000).'),
    },
    name: 'run_command',
    title: 'Run command',
  },
  {
    apiName: 'getCommandOutput',
    description: 'Retrieve output from a background command in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      commandId: z.string().describe('Background command ID.'),
    },
    name: 'get_command_output',
    readOnly: true,
    title: 'Get command output',
  },
  {
    apiName: 'killCommand',
    description: 'Terminate a background command in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      commandId: z.string().describe('Background command ID to terminate.'),
    },
    name: 'kill_command',
    title: 'Kill command',
  },
  {
    apiName: 'executeCode',
    description: 'Execute Python, JavaScript, or TypeScript code directly in the cloud sandbox.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      code: z.string().describe('Code to execute.'),
      description: z.string().describe('Brief description of what the code does.'),
      language: z.enum(['python', 'javascript', 'typescript']).describe('Programming language.'),
    },
    name: 'execute_code',
    title: 'Execute code',
  },
  {
    apiName: 'exportFile',
    description: 'Export a file from the cloud sandbox to cloud storage for the user to download.',
    identifier: CLOUD_SANDBOX_ID,
    inputSchema: {
      path: z.string().describe('Path of the file in the sandbox to export.'),
    },
    name: 'export_file',
    title: 'Export file',
  },
];

/** Canonical list of Hand MCP tool specs for a given Brain-Hand mode. */
export const getHandMcpToolSpecs = (mode: HeteroHandToolsMode): readonly HandMcpToolSpec[] => {
  switch (mode) {
    case 'local-system': {
      return HAND_MCP_LOCAL_SYSTEM_TOOLS;
    }
    case 'cloud-sandbox': {
      return HAND_MCP_CLOUD_SANDBOX_TOOLS;
    }
    case 'none': {
      return [];
    }
  }
};

/** Full Claude Code wire names (`mcp__lobe_cc__<name>`) for read-only hand tools. */
export const HAND_MCP_READ_ONLY_TOOL_FULL_NAMES: readonly string[] = [
  ...new Set(
    [...HAND_MCP_LOCAL_SYSTEM_TOOLS, ...HAND_MCP_CLOUD_SANDBOX_TOOLS]
      .filter((t) => t.readOnly)
      .map((t) => `mcp__${ASK_USER_MCP_SERVER_NAME}__${t.name}`),
  ),
];

const textResult = (value: string, isError = false): McpToolResult => ({
  content: [{ text: value, type: 'text' }],
  ...(isError && { isError: true }),
});

const errorMessage = (error: unknown) =>
  (error as { message?: string })?.message ?? String(error ?? 'Unknown error');

/**
 * Build first-class MCP tools for a Brain-Hand run (`local-system` or `cloud-sandbox`).
 * Every call routes through the server's `aiAgent.heteroToolExec` endpoint with the
 * run's operation token; the server resolves the authoritative Hand target from
 * `agent_operations.metadata.heteroHand` and returns text plus multimodal images.
 */
export const buildHandMcpTools = (
  port: Pick<LobeHubToolPort, 'exec'>,
  mode: HeteroHandToolsMode,
): McpExtraTool[] =>
  getHandMcpToolSpecs(mode).map((spec) => ({
    description: spec.description,
    handler: async (operationId, args) => {
      try {
        const result = await port.exec(operationId, {
          api: spec.apiName,
          arguments: args,
          identifier: spec.identifier,
        });
        if (result.success) {
          const answer = textResult(result.content || '(no output)');
          if (result.images?.length) answer.content.push(...(await loadToolImages(result.images)));
          return answer;
        }
        return textResult(result.content || result.error?.message || 'The tool call failed.', true);
      } catch (error) {
        return textResult(`Hand tool ${spec.name} failed: ${errorMessage(error)}`, true);
      }
    },
    inputSchema: spec.inputSchema,
    name: spec.name,
    title: spec.title,
  }));
