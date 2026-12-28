'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinRenderProps } from '@lobechat/types';
import path from 'path-browserify-esm';
import { memo, useMemo } from 'react';

import {
  ToolResult,
  ToolResultCode,
  ToolResultDiff,
  ToolResultEmpty,
  ToolResultNoOutput,
  ToolResultOutput,
} from '../../ToolResult';
import {
  type DeviceCommand,
  parseDeviceEditDiff,
  parseDeviceReadOutput,
} from '../../utils/deviceCommand';
import { getRunCommandStdout, isCommandFinished } from '../../utils/runCommand';

export interface DeviceCommandRenderProps extends BuiltinRenderProps<
  { command?: string; description?: string },
  RunCommandState
> {
  deviceCommand: DeviceCommand;
}

const isFailedRun = (pluginState?: RunCommandState | null): boolean => {
  if (!pluginState) return false;
  if (pluginState.success === false) return true;
  return typeof pluginState.exitCode === 'number' && pluginState.exitCode !== 0;
};

const getLanguage = (filePath?: string) =>
  (filePath && path.extname(filePath).slice(1).toLowerCase()) || undefined;

/**
 * Expanded tool card for `lh device exec|read|edit|write|cp|use`:
 * - `edit` renders a native unified `CodeDiff` matching Claude Code's Edit card.
 * - `read` syntax-highlights single-file text output with line gutters stripped.
 * - `exec` displays the clean remote command without `lh device exec <id> --`.
 */
const DeviceCommandRender = memo<DeviceCommandRenderProps>(
  ({ content, deviceCommand, pluginState }) => {
    const output = getRunCommandStdout(pluginState, content);
    const stderr = pluginState?.stderr?.trim() || '';
    const failed = isFailedRun(pluginState);

    const parsedDiff = useMemo(() => {
      if (deviceCommand.kind !== 'edit') return undefined;
      return parseDeviceEditDiff(
        output,
        failed
          ? undefined
          : {
              filePath: deviceCommand.path,
              newString: deviceCommand.newString,
              oldString: deviceCommand.oldString,
            },
      );
    }, [deviceCommand, failed, output]);

    const parsedRead = useMemo(() => {
      if (deviceCommand.kind !== 'read' || failed || deviceCommand.paths.length > 1)
        return undefined;
      return parseDeviceReadOutput(output);
    }, [deviceCommand, failed, output]);

    const errorOutput = stderr && <ToolResultOutput error={failed}>{stderr}</ToolResultOutput>;

    if (deviceCommand.kind === 'edit' && parsedDiff) {
      const filePath = parsedDiff.filePath || deviceCommand.path || '';

      return (
        <ToolResult>
          <ToolResultDiff
            fileName={filePath && path.basename(filePath)}
            language={getLanguage(filePath)}
            newContent={parsedDiff.newContent}
            oldContent={parsedDiff.oldContent}
          />
          {errorOutput}
        </ToolResult>
      );
    }

    if (deviceCommand.kind === 'read' && parsedRead?.content) {
      return (
        <ToolResult>
          <ToolResultCode language={getLanguage(parsedRead.filePath || deviceCommand.paths[0])}>
            {parsedRead.content}
          </ToolResultCode>
          {parsedRead.truncatedNote && (
            <ToolResultEmpty>{parsedRead.truncatedNote}</ToolResultEmpty>
          )}
          {errorOutput}
        </ToolResult>
      );
    }

    if (deviceCommand.kind === 'write' && !failed && deviceCommand.content) {
      return (
        <ToolResult>
          <ToolResultCode language={getLanguage(deviceCommand.path)}>
            {deviceCommand.content}
          </ToolResultCode>
          {errorOutput}
        </ToolResult>
      );
    }

    // `cp`, `use`, a multi-file `read` or a failed `edit` / `write` only have what was printed.
    const command = deviceCommand.kind === 'exec' ? deviceCommand.command : undefined;
    if (!command && !output && !stderr) return null;

    return (
      <ToolResult>
        {command && (
          <ToolResultCode
            label={deviceCommand.kind === 'exec' ? deviceCommand.cwd : undefined}
            language={'sh'}
          >
            {command}
          </ToolResultCode>
        )}
        {output && <ToolResultOutput>{output}</ToolResultOutput>}
        {errorOutput}
        {!output && !stderr && isCommandFinished(pluginState) && <ToolResultNoOutput />}
      </ToolResult>
    );
  },
);

DeviceCommandRender.displayName = 'DeviceCommandRender';

export default DeviceCommandRender;
