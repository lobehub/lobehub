import { RemoteDeviceApiName } from '../../types';
import { ActivateDeviceInspector } from './ActivateDevice';
import { GetEnvironmentBuildLogsInspector } from './GetEnvironmentBuildLogs';
import { GetEnvironmentBuildStatusInspector } from './GetEnvironmentBuildStatus';
import { ListOnlineDevicesInspector } from './ListOnlineDevices';

export const RemoteDeviceInspectors = {
  [RemoteDeviceApiName.activateDevice]: ActivateDeviceInspector,
  [RemoteDeviceApiName.getEnvironmentBuildLogs]: GetEnvironmentBuildLogsInspector,
  [RemoteDeviceApiName.getEnvironmentBuildStatus]: GetEnvironmentBuildStatusInspector,
  [RemoteDeviceApiName.listOnlineDevices]: ListOnlineDevicesInspector,
};
