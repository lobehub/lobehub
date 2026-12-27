'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { Laptop } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { LineStats } from '../../components/FileChangeStats';
import { FilePathDisplay } from '../../components/FilePathDisplay';
import { InspectorRow, type InspectorRowProps } from '../../components/InspectorRow';
import {
  type DeviceCommand,
  parseDeviceEditDiff,
  stripRemotePrefix,
} from '../../utils/deviceCommand';
import { getCommandFailure, getRunCommandStdout } from '../../utils/runCommand';
import { formatReadLineRange } from '../ReadLocalFile/formatLineRange';

export interface DeviceCommandInspectorProps extends BuiltinInspectorProps<
  { command?: string; description?: string },
  RunCommandState
> {
  deviceCommand: DeviceCommand;
}

const filePath = (path?: string) => (path ? <FilePathDisplay filePath={path} /> : undefined);

/**
 * Title row for `lh device exec|read|edit|write|cp|use` shell calls. Strips the
 * remote CLI boilerplate (`lh device exec <id> --`) so a file step on another
 * machine reads like the native file tools; the laptop mark says it ran there.
 */
export const DeviceCommandInspector = memo<DeviceCommandInspectorProps>(
  ({ args, deviceCommand, isArgumentsStreaming, isLoading, partialArgs, pluginState, result }) => {
    const { t } = useTranslation('plugin');
    const active = !!(isArgumentsStreaming || isLoading);
    const error = active ? undefined : getCommandFailure(pluginState, result?.error);

    const editDiff = useMemo(() => {
      if (deviceCommand.kind !== 'edit' || active || error || result?.error) return undefined;
      const output = getRunCommandStdout(pluginState, result?.content);
      return parseDeviceEditDiff(output, {
        filePath: deviceCommand.path,
        newString: deviceCommand.newString,
        oldString: deviceCommand.oldString,
      });
    }, [active, deviceCommand, error, pluginState, result?.content, result?.error]);

    const slots = useMemo((): Pick<InspectorRowProps, 'code' | 'meta' | 'subject' | 'to'> => {
      switch (deviceCommand.kind) {
        case 'exec': {
          const description = args?.description || partialArgs?.description;
          return { code: !description, subject: description || deviceCommand.command };
        }
        case 'read': {
          const extraCount = deviceCommand.paths.length - 1;
          return {
            meta: [
              formatReadLineRange({ limit: deviceCommand.limit, offset: deviceCommand.offset }),
              extraCount > 0 && `+${extraCount}`,
            ],
            subject: filePath(deviceCommand.paths[0]),
          };
        }
        case 'edit': {
          return {
            meta: editDiff && (
              <LineStats
                hideZeroDeltas
                linesAdded={editDiff.linesAdded}
                linesDeleted={editDiff.linesDeleted}
              />
            ),
            subject: filePath(deviceCommand.path),
          };
        }
        case 'write': {
          return { subject: filePath(deviceCommand.path) };
        }
        case 'cp': {
          return {
            subject: filePath(stripRemotePrefix(deviceCommand.src)),
            to: filePath(stripRemotePrefix(deviceCommand.dst)),
          };
        }
        default: {
          return { code: true, subject: deviceCommand.cwd || deviceCommand.deviceId };
        }
      }
    }, [args?.description, deviceCommand, editDiff, partialArgs?.description]);

    return (
      <InspectorRow
        {...slots}
        active={active}
        error={error}
        icon={<Laptop size="1em" />}
        title={t(`builtins.deviceCommand.${deviceCommand.kind}` as any)}
      />
    );
  },
);

DeviceCommandInspector.displayName = 'DeviceCommandInspector';
