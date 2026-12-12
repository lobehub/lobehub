import type { DropdownItem } from '@lobehub/ui';
import type { ComponentType } from 'react';

/** The home sidebar's channel section; it receives the section's layout menu items. */
const ChannelList: ComponentType<{ layoutMenuItems?: DropdownItem[] }> = () => null;

/** One project's channels in its sidebar. */
export const ChannelSection: ComponentType<{ itemKey: string; projectId: string }> = () => null;

export default ChannelList;
