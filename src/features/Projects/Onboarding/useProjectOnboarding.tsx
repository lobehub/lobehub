import { Button } from '@lobehub/ui';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useLinearIntegration } from '@/features/Integrations/useLinearIntegration';
import { useGlobalStore } from '@/store/global';
import type { ProjectDetail } from '@/store/project';

import ImportTrigger from '../LinearSync/ImportTrigger';
import { getOnboardingCardVisible, type OnboardingChecklist } from './steps';
import { useOnboardingActions } from './useOnboardingActions';
import { useOnboardingChecklist } from './useOnboardingChecklist';

export type OnboardingBasicActions = Record<
  OnboardingChecklist['basics'][number]['key'],
  ReactNode
>;

/** The project's setup checklist with what each step does, whichever surface shows it. */
export const useProjectOnboarding = (detail: ProjectDetail, onComposerRequest: () => void) => {
  const { t } = useTranslation('project');
  const { project } = detail;
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const linear = useLinearIntegration();
  const [waitingForScript, setWaitingForScript] = useState(false);
  const { checklist, refreshSites } = useOnboardingChecklist(detail, waitingForScript);
  const { inviteMembers, openConnection, openTasks } = useOnboardingActions(detail, refreshSites);

  const siteWaiting = checklist.connect.some((item) => item.site === 'waiting');
  if (siteWaiting !== waitingForScript) setWaitingForScript(siteWaiting);

  const canImportFromLinear = linear.enabled && linear.connections.length > 0;

  const basicActions: OnboardingBasicActions = {
    firstChat: (
      <Button size="small" onClick={onComposerRequest}>
        {t('onboarding.basics.firstChat.action')}
      </Button>
    ),
    importTasks: (
      <>
        <Button size="small" onClick={openTasks}>
          {t('onboarding.basics.importTasks.create')}
        </Button>
        {canImportFromLinear ? (
          <ImportTrigger connections={linear.connections} projectId={project.id} variant="button" />
        ) : null}
      </>
    ),
    inviteMembers: (
      <Button size="small" onClick={inviteMembers}>
        {t('onboarding.basics.inviteMembers.action')}
      </Button>
    ),
  };

  return {
    basicActions,
    checklist,
    dismiss: () => updateSystemStatus({ dismissedProjectOnboarding: { [project.id]: true } }),
    openConnection,
    visible: getOnboardingCardVisible(checklist, { canManage: true, dismissed: false }),
  };
};
