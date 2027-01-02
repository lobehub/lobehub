import { type BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { LocalSystemApiName, LocalSystemIdentifier } from './types';

/**
 * Every runtime that can execute this tool — the desktop IPC path, a routed
 * device (`lh connect` or the desktop gateway) and the cloud sandbox — uploads
 * an image before returning it, so `readFile` can always hand the model a
 * visual result. The description therefore has no environment-specific variant.
 */
export const READ_FILE_DESCRIPTION =
  'Read text and document files (txt/md/json/source code/pdf/docx/etc.) or local image files (PNG/JPEG/GIF/WebP). For a local image path, call readFile directly so the image is uploaded as a visual tool result. Never use shell commands to convert images to base64/data URI text or copy encoded image data between tools. Other binary files (.bin/.exe/.zip/.b64/encoded blobs) are rejected with a structured error — use runCommand with file/hexdump/strings to inspect those instead. Text output is capped at 500K chars total and 8K chars per line; for larger files, use a narrower line range or grepContent.';

export const LocalSystemManifest: BuiltinToolManifest = {
  executors: ['client', 'server'],
  api: [
    {
      defaultTimeoutMs: 30_000,
      description: READ_FILE_DESCRIPTION,
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.readFile,
      parameters: {
        properties: {
          loc: {
            description:
              "Optional range of lines to read [startLine, endLine], 0-based and end-exclusive (e.g. [0, 1000] reads the first 1000 lines). Defaults to [0, 1000] if not specified; request a wider window to read more at once — output is capped at 500K chars. Each line is prefixed with its 1-based line number; a window that doesn't reach the end of the file starts with a '(lines 1-1000 of 2545)' marker showing the total.",
            items: {
              type: 'number',
            },
            type: 'array',
          },
          path: {
            description: 'The file path to read',
            type: 'string',
          },
        },
        required: ['path'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        'Search for files within the workspace based on a query string and optional filter options. Input should include the search query and any filter options. Output is a JSON array of matching file paths.',
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.searchFiles,
      parameters: {
        properties: {
          contentContains: {
            description: 'The file content must contain this string',
            type: 'string',
          },
          createdAfter: {
            description:
              'Files created after this date (ISO 8601 format, e.g., 2023-10-26T10:00:00Z)',
            format: 'date-time',
            type: 'string',
          },
          createdBefore: {
            description: 'Files created before this date (ISO 8601 format)',
            format: 'date-time',
            type: 'string',
          },
          exclude: {
            description: 'Array of file or directory paths to exclude',
            items: {
              type: 'string',
            },
            type: 'array',
          },
          fileTypes: {
            description: 'Array of file types to include (e.g., "public.image", "txt")',
            items: {
              type: 'string',
            },
            type: 'array',
          },
          keywords: {
            description: 'The search keywords string (can include partial names or keywords)',
            type: 'string',
          },
          scope: {
            description:
              "Working directory scope. Limits the search to this directory. Omit to default to the user's workspace directory. Use a specific path when the user names one explicitly.",
            type: 'string',
          },
          limit: {
            description: 'Limit the number of results returned',
            type: 'number',
          },
          liveUpdate: {
            description: 'Whether to update search results live (if supported)',
            type: 'boolean',
          },
          modifiedAfter: {
            description: 'Files modified after this date (ISO 8601 format)',
            format: 'date-time',
            type: 'string',
          },
          modifiedBefore: {
            description: 'Files modified before this date (ISO 8601 format)',
            format: 'date-time',
            type: 'string',
          },
          sortBy: {
            description: 'Sort results by',
            enum: ['name', 'date', 'size'],
            type: 'string',
          },
          sortDirection: {
            description: 'Sort direction',
            enum: ['asc', 'desc'],
            type: 'string',
          },
        },
        required: ['keywords'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        'Moves or renames multiple files/directories. Input is an array of objects, each containing an oldPath and a newPath.',
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.moveFiles,
      parameters: {
        properties: {
          items: {
            description: 'A list of move/rename operations to perform.',
            items: {
              properties: {
                newPath: {
                  description:
                    'The target absolute path for the file/directory (can include a new name).',
                  type: 'string',
                },
                oldPath: {
                  description: 'The current absolute path of the file/directory to move or rename.',
                  type: 'string',
                },
              },
              required: ['oldPath', 'newPath'],
              type: 'object',
            },
            type: 'array',
          },
        },
        required: ['items'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 30_000,
      description:
        'Write content to a specific file. Input should be the file path and content. Overwrites existing file or creates a new one.',
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.writeFile,
      parameters: {
        properties: {
          content: {
            description: 'The content to write',
            type: 'string',
          },
          path: {
            description: 'The file path to write to',
            type: 'string',
          },
        },
        required: ['path', 'content'],
        type: 'object',
      },
      // Queues with editFile on the same path: parallel read-modify-writes of
      // one file would otherwise drop all but the last edit.
      serializeBy: 'path',
    },
    {
      defaultTimeoutMs: 30_000,
      description:
        'Perform exact string replacements in files. Must read the file first before editing. old_string must match exactly once unless replace_all is set.',
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.editFile,
      parameters: {
        properties: {
          file_path: {
            description: 'The absolute path to the file to modify',
            type: 'string',
          },
          new_string: {
            description: 'The text to replace with (must differ from old_string)',
            type: 'string',
          },
          old_string: {
            description:
              'The exact text to replace. Must be unique in the file — include surrounding lines to disambiguate — unless replace_all is true',
            type: 'string',
          },
          replace_all: {
            description: 'Replace all occurrences of old_string (default: false)',
            type: 'boolean',
          },
        },
        required: ['file_path', 'old_string', 'new_string'],
        type: 'object',
      },
      serializeBy: 'file_path',
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        "Run a short Python (default) or JavaScript snippet on this computer and return what it prints. Use it for calculations, parsing and data work that is clearer as code than as a shell pipeline; for anything that belongs in the project, write a file and run it with runCommand. Each call is a fresh process on the user's own machine, NOT a sandbox and NOT a notebook session: nothing carries over between calls, so repeat the imports and recompute the values each time, and write results to a file if a later call needs them. Only what the code prints comes back. The interpreter has to be installed already — if it is not, the result says so and running the same code again will not change that.",
      humanIntervention: 'required',
      name: LocalSystemApiName.executeCode,
      parameters: {
        properties: {
          code: {
            description:
              'The code to run, up to 16000 characters (about 8000 on Windows). Print what you need to see: the return value of the last expression is not reported.',
            type: 'string',
          },
          description: {
            description:
              'Clear description of what this code does (5-10 words, in active voice). Use the same language as the user input.',
            type: 'string',
          },
          language: {
            description: 'python (default) or javascript. JavaScript runs on Node.',
            enum: ['python', 'javascript'],
            type: 'string',
          },
          timeout: {
            description:
              'How long to wait for the code, in milliseconds (default 60000, max 600000).',
            type: 'number',
          },
        },
        required: ['description', 'code'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        'Start a terminal session to execute a shell command and return console output collected during the wait window (60 seconds by default, up to 600000ms via `timeout`). If the command is still running after the wait window, the result includes `shell_id` for later observation or termination. The command gets no keyboard input: start a login, REPL or TUI with `lh term new --name <name> -- <command>` instead, so you can read its screen and answer it.',
      humanIntervention: 'required',
      name: LocalSystemApiName.runCommand,
      parameters: {
        properties: {
          command: {
            description: 'The shell command to execute',
            type: 'string',
          },
          credentialKey: {
            description:
              'An approved saved kv-env credential for this foreground command on the selected managed cloud computer. Pass its key, never its value. Omit for ordinary commands.',
            type: 'string',
          },
          description: {
            description:
              'Clear description of what this command does (5-10 words, in active voice). Use the same language as the user input.',
            type: 'string',
          },
          env: {
            additionalProperties: { type: 'string' },
            description:
              'Optional non-secret environment variables. For saved secrets use credentialKey instead; never put secret values in tool arguments.',
            type: 'object',
          },
          run_in_background: {
            description:
              'Set to true to return immediately with a `shell_id`, while the command keeps running. Read its first output with a short getCommandOutput. Nothing tells you when it ends, so run work whose result you need in the foreground with a long `timeout`. Not for programs that ask for input: use `lh term`.',
            type: 'boolean',
          },
          timeout: {
            description:
              'How long to wait for the command, in milliseconds (default 60000, max 600000). Does not kill the command when it elapses — the result carries a `shell_id` you can keep observing. Size it to the work: a test suite or build deserves a long single wait rather than a series of short ones.',
            type: 'number',
          },
        },
        required: ['description', 'command'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        'Retrieve output from a running or completed background shell command. Blocks until the command exits or `timeout` elapses, then reports whether it is still running. Prefer one long wait over repeated short polls.',
      name: LocalSystemApiName.getCommandOutput,
      parameters: {
        properties: {
          filter: {
            description:
              'Optional regex pattern to filter output lines. Only matching lines are returned.',
            type: 'string',
          },
          shell_id: {
            description: 'The ID of the background shell to retrieve output from',
            type: 'string',
          },
          timeout: {
            description:
              'How long to wait for the command to exit, in milliseconds (default 60000, max 600000). Does not kill the command when it elapses. Raise it instead of calling this repeatedly — each call is a full model turn, so ten 60s polls cost ten turns to learn what one 600s wait reports once.',
            type: 'number',
          },
        },
        required: ['shell_id'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 10_000,
      description: 'Kill a running background shell command by its ID.',
      name: LocalSystemApiName.killCommand,
      parameters: {
        properties: {
          shell_id: {
            description: 'The ID of the background shell to kill',
            type: 'string',
          },
        },
        required: ['shell_id'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        'Search for content within files using regex patterns. Supports various output modes and filtering options.',
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.grepContent,
      parameters: {
        properties: {
          '-A': {
            description:
              'Number of lines to show after each match (requires output_mode: "content")',
            type: 'number',
          },
          '-B': {
            description:
              'Number of lines to show before each match (requires output_mode: "content")',
            type: 'number',
          },
          '-C': {
            description:
              'Number of lines to show before and after each match (requires output_mode: "content")',
            type: 'number',
          },
          '-i': {
            description: 'Case insensitive search',
            type: 'boolean',
          },
          '-n': {
            description: 'Show line numbers in output (requires output_mode: "content")',
            type: 'boolean',
          },
          'glob': {
            description: 'Glob pattern to filter files (e.g. "*.js", "*.{ts,tsx}")',
            type: 'string',
          },
          'head_limit': {
            description: 'Limit output to first N results',
            type: 'number',
          },
          'multiline': {
            description: 'Enable multiline mode where . matches newlines',
            type: 'boolean',
          },
          'output_mode': {
            description:
              'Output mode: "content" (matching lines), "files_with_matches" (file paths), "count" (match counts)',
            enum: ['content', 'files_with_matches', 'count'],
            type: 'string',
          },
          'pattern': {
            description: 'The regular expression pattern to search for',
            type: 'string',
          },
          'scope': {
            description:
              'Working directory scope. Limits the search to this directory. Defaults to the current working directory.',
            type: 'string',
          },
          'type': {
            description: 'File type to search (e.g. "js", "py", "rust")',
            type: 'string',
          },
        },
        required: ['pattern'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 60_000,
      description:
        'Find files matching glob patterns. Supports standard glob syntax like "**/*.js" or "src/**/*.ts".',
      humanIntervention: {
        dynamic: {
          default: 'never',
          policy: 'required',
          type: 'pathScopeAudit',
        },
      },
      name: LocalSystemApiName.globFiles,
      parameters: {
        properties: {
          limit: {
            description:
              'Maximum number of matches to collect during execution. When omitted, the runtime applies a conservative default limit.',
            type: 'number',
          },
          pattern: {
            description:
              'The glob pattern to match files against (e.g. "**/*.js", "src/**/*.ts"). Relative patterns are resolved against the scope.',
            type: 'string',
          },
          scope: {
            description:
              "Working directory scope. When `pattern` is relative, it is joined with this scope. Omit to default to the user's workspace directory. Use a specific path when the user names one explicitly.",
            type: 'string',
          },
        },
        required: ['pattern'],
        type: 'object',
      },
    },
  ],
  identifier: LocalSystemIdentifier,
  meta: {
    avatar: '📁',
    description: 'Access and manage local files, run shell commands on your desktop',
    readme:
      'Access your local filesystem on desktop. Read, write, search, and organize files. Execute shell commands with background task support and grep content with regex patterns.',
    title: 'Local System',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
