'use client';

import Page from '@/features/Settings/triggers';

/** Same page as personal settings; the list follows the active workspace. */
const WorkspaceTriggersSetting = () => <Page showSettingHeader={false} />;

WorkspaceTriggersSetting.displayName = 'WorkspaceTriggersSetting';

export default WorkspaceTriggersSetting;
