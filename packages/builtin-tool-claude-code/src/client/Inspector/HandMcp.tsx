'use client';

import {
  createGlobLocalFilesInspector,
  createGrepContentInspector,
  createReadLocalFileInspector,
  createWriteLocalFileInspector,
} from '@lobechat/shared-tool-ui/inspectors';
import { inspectorTextStyles, shinyTextStyles } from '@lobechat/shared-tool-ui/styles';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { memo } from 'react';

import { ClaudeCodeApiName } from '../../types';
import { BashInspector } from './Bash';
import { EditInspector } from './Edit';
import { HAND_MCP_PREFIX } from './handMcpLabels';

const SharedReadInspector = createReadLocalFileInspector(ClaudeCodeApiName.Read);
const SharedWriteInspector = createWriteLocalFileInspector(ClaudeCodeApiName.Write);
const SharedGlobInspector = createGlobLocalFilesInspector(ClaudeCodeApiName.Glob);
const SharedGrepInspector = createGrepContentInspector({
  noResultsKey: 'No results',
  translationKey: ClaudeCodeApiName.Grep,
});

interface HandReadArgs {
  endLine?: number;
  loc?: number[];
  path?: string;
  startLine?: number;
}

const mapReadArgs = (args?: HandReadArgs) => {
  const startLine = args?.startLine ?? (Array.isArray(args?.loc) ? args.loc[0] : undefined);
  const endLine = args?.endLine ?? (Array.isArray(args?.loc) ? args.loc[1] : undefined);
  return { endLine, path: args?.path, startLine };
};

const HandReadInspector = memo<BuiltinInspectorProps<HandReadArgs>>((props) => (
  <SharedReadInspector
    {...props}
    args={mapReadArgs(props.args)}
    partialArgs={mapReadArgs(props.partialArgs)}
  />
));
HandReadInspector.displayName = 'ClaudeCodeHandReadInspector';

interface HandEditArgs {
  all?: boolean;
  file_path?: string;
  new_string?: string;
  old_string?: string;
  path?: string;
  replace?: string;
  replace_all?: boolean;
  search?: string;
}

const mapEditArgs = (args?: HandEditArgs) =>
  args
    ? {
        file_path: args.file_path ?? args.path,
        new_string: args.new_string ?? args.replace,
        old_string: args.old_string ?? args.search,
        replace_all: args.replace_all ?? args.all,
      }
    : undefined;

const HandEditInspector = memo<BuiltinInspectorProps<HandEditArgs>>((props) => (
  <EditInspector
    {...(props as any)}
    args={mapEditArgs(props.args)}
    partialArgs={mapEditArgs(props.partialArgs)}
  />
));
HandEditInspector.displayName = 'ClaudeCodeHandEditInspector';

interface SimpleHandArgs {
  commandId?: string;
  description?: string;
  directoryPath?: string;
  keywords?: string;
  language?: string;
  path?: string;
  shell_id?: string;
}

const createSimpleHandInspector = (
  label: string,
  pickDetail: (args?: SimpleHandArgs) => string | undefined,
): BuiltinInspector => {
  const Component = memo<BuiltinInspectorProps<SimpleHandArgs>>(
    ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
      const detail = pickDetail(args || partialArgs);
      const isRunning = isArgumentsStreaming || isLoading;
      return (
        <div className={inspectorTextStyles.root}>
          <span className={cx(isRunning && shinyTextStyles.shinyText)}>
            {detail ? `${label}: ` : label}
          </span>
          {detail && <code>{detail}</code>}
        </div>
      );
    },
  );
  Component.displayName = `ClaudeCodeHand${label.replaceAll(/\s+/g, '')}Inspector`;
  return Component as unknown as BuiltinInspector;
};

/**
 * Inspectors for Brain-Hand MCP tools (`mcp__lobe_cc__read_file`, `edit_file`,
 * `run_command`, …) so they render with the same clean UI as native Claude Code
 * tool rows instead of raw MCP wire identifiers.
 */
export const HandMcpInspectors: Record<string, BuiltinInspector> = {
  [`${HAND_MCP_PREFIX}edit_file`]: HandEditInspector as unknown as BuiltinInspector,
  [`${HAND_MCP_PREFIX}execute_code`]: createSimpleHandInspector(
    'Execute code',
    (args) => args?.description || args?.language,
  ),
  [`${HAND_MCP_PREFIX}export_file`]: createSimpleHandInspector('Export file', (args) => args?.path),
  [`${HAND_MCP_PREFIX}get_command_output`]: createSimpleHandInspector(
    'Command output',
    (args) => args?.shell_id || args?.commandId,
  ),
  [`${HAND_MCP_PREFIX}glob_files`]: SharedGlobInspector as unknown as BuiltinInspector,
  [`${HAND_MCP_PREFIX}grep_content`]: SharedGrepInspector as unknown as BuiltinInspector,
  [`${HAND_MCP_PREFIX}kill_command`]: createSimpleHandInspector(
    'Kill command',
    (args) => args?.shell_id || args?.commandId,
  ),
  [`${HAND_MCP_PREFIX}list_files`]: createSimpleHandInspector(
    'List files',
    (args) => args?.directoryPath,
  ),
  [`${HAND_MCP_PREFIX}move_files`]: createSimpleHandInspector('Move files', () => undefined),
  [`${HAND_MCP_PREFIX}read_file`]: HandReadInspector as unknown as BuiltinInspector,
  [`${HAND_MCP_PREFIX}run_command`]: BashInspector as unknown as BuiltinInspector,
  [`${HAND_MCP_PREFIX}search_files`]: createSimpleHandInspector(
    'Search files',
    (args) => args?.keywords,
  ),
  [`${HAND_MCP_PREFIX}write_file`]: SharedWriteInspector as unknown as BuiltinInspector,
};
