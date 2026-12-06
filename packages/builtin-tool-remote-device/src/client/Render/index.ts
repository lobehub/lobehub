import { RemoteDeviceApiName } from '../../types';
import ActivateDevice from './ActivateDevice';
import GetEnvironmentBuildLogs from './GetEnvironmentBuildLogs';
import GetEnvironmentBuildStatus from './GetEnvironmentBuildStatus';
import ListDevices from './ListDevices';

export const RemoteDeviceRenders = {
  [RemoteDeviceApiName.activateDevice]: ActivateDevice,
  [RemoteDeviceApiName.getEnvironmentBuildLogs]: GetEnvironmentBuildLogs,
  [RemoteDeviceApiName.getEnvironmentBuildStatus]: GetEnvironmentBuildStatus,
  [RemoteDeviceApiName.listOnlineDevices]: ListDevices,
};
