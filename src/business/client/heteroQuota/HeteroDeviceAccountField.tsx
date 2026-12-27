import { memo } from 'react';

export interface HeteroDeviceAccountFieldProps {
  agentId: string;
  deviceId: string;
  providerType: string;
}

const HeteroDeviceAccountField = memo<HeteroDeviceAccountFieldProps>(() => null);

HeteroDeviceAccountField.displayName = 'HeteroDeviceAccountField';

export default HeteroDeviceAccountField;
