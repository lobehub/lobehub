'use client';

import { AgentProfileView } from '../profile';

/** `/agent/:aid/devices` — which devices the agent may operate: all of them, or one pool's. */
const AgentDevicesPage = () => <AgentProfileView view="devices" />;

export default AgentDevicesPage;
