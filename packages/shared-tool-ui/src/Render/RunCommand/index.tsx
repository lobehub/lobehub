'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import { ToolResult, ToolResultCode, ToolResultNoOutput, ToolResultOutput } from '../../ToolResult';
import { getDeviceCommand } from '../../utils/deviceCommand';
import {
  getCommandFailure,
  getRunCommandDisplayCommand,
  getRunCommandStdout,
  isCommandFinished,
} from '../../utils/runCommand';
import DeviceCommandRender from '../DeviceCommand';

interface RunCommandArgs {
  background?: boolean;
  command: string;
  description?: string;
  timeout?: number;
}

const RunCommand = memo<BuiltinRenderProps<RunCommandArgs, RunCommandState>>((props) => {
  const { args, content, pluginState } = props;
  const deviceCommand = getDeviceCommand(args?.command);
  if (deviceCommand) {
    return <DeviceCommandRender {...props} deviceCommand={deviceCommand} />;
  }

  const output = getRunCommandStdout(pluginState, content);
  const stderr = pluginState?.stderr?.trim();
  const command = getRunCommandDisplayCommand(args?.command);

  if (!command && !output && !stderr) return null;

  return (
    <ToolResult>
      {command && <ToolResultCode language={'sh'}>{command}</ToolResultCode>}
      {output && <ToolResultOutput>{output}</ToolResultOutput>}
      {stderr && (
        <ToolResultOutput error={!!getCommandFailure(pluginState)}>{stderr}</ToolResultOutput>
      )}
      {!output && !stderr && isCommandFinished(pluginState) && <ToolResultNoOutput />}
    </ToolResult>
  );
});

RunCommand.displayName = 'RunCommand';

export default RunCommand;
