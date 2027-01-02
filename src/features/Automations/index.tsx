'use client';

import AutomationList from './AutomationList';

/**
 * The automations page body, shared by personal (`/settings/automations`) and
 * workspace (`/:slug/settings/automations`) settings — the list is scoped by
 * the active workspace, not by which page mounts it.
 */
const Automations = () => <AutomationList />;

export default Automations;
