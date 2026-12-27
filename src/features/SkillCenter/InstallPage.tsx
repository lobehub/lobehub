'use client';

import { Button, Flexbox, Icon, Popover, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { type SkillsHost, SkillsHostProvider } from '@/features/Marketplace/Skills/SkillsHost';
import SkillsPage from '@/features/Marketplace/Skills/SkillsPage';

import AccessSwitches from './AccessSwitches';
import AgentIcons from './AgentIcons';
import InstallPanel from './InstallPanel';
import PageFrame from './PageFrame';
import { SidePanel } from './SidePanel';
import SkillPanel from './SkillPanel';
import { useAssistants } from './useAssistants';
import { type InstallTargets, useInstallTargets } from './useInstallTargets';
import { usePanel } from './usePanel';
import { useSkillCenter } from './useSkillCenter';

const SCROLL_ID = 'skill-install-scroll';

const styles = stylex.create({
  catalog: { display: 'flex', flexDirection: 'column' },
  menu: {
    maxHeight: 'min(480px, 70vh)',
    overflowY: 'auto',
    width: 280,
  },
});

/** Who the picked skills of a repository go to. */
const TargetPicker = ({ targets }: { targets: InstallTargets }) => {
  const { t } = useTranslation('setting');
  return (
    <Popover
      placement={'bottomRight'}
      trigger={'click'}
      content={
        <div {...stylex.props(styles.menu)}>
          <AccessSwitches
            installing
            agents={targets.agents}
            assistantIds={targets.assistantIds}
            assistants={targets.assistants}
            onAssistant={targets.setAssistant}
            onLocalAgent={targets.setLocalAgent}
          />
        </div>
      }
    >
      <Button variant={'secondary'}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Text type={'secondary'}>{t('skillCenter.install.for')}</Text>
          {targets.count > 0 ? (
            <AgentIcons
              agents={targets.agents}
              assistantIds={targets.assistantIds}
              assistants={targets.assistants}
            />
          ) : (
            t('skillCenter.nav.library')
          )}
          <Icon icon={ChevronDownIcon} size={ICON_SIZE.sm} />
        </Flexbox>
      </Button>
    </Popover>
  );
};

/** The Marketplace's own catalog, inside the Skills area (`/skills/install`). */
const InstallPage = () => {
  const { t } = useTranslation('setting');
  const { cards, localAgents } = useSkillCenter();
  const assistants = useAssistants();
  const targets = useInstallTargets(localAgents);
  const panel = usePanel();
  const { current, show } = panel;
  // The library has the skill before its agents do; the panel waits for both.
  const [installing, setInstalling] = useState<string>();

  // The panel's address names a library skill by its row, a Market one by its identifier.
  const installed = current
    ? cards.find(
        ({ item, key }) =>
          key === current || (item?.source === 'market' && item.identifier === current),
      )
    : undefined;

  const host: SkillsHost = {
    githubTargets: <TargetPicker targets={targets} />,
    onGithubImported: targets.give,
    openLibrarySkill: show,
    openSkill: show,
  };

  return (
    <SkillsHostProvider value={host}>
      <PageFrame
        scrollId={SCROLL_ID}
        title={t('skillCenter.nav.install')}
        panel={
          <SidePanel open={!!current} onClose={panel.close}>
            {installed && installing !== current ? (
              <SkillPanel
                assistants={assistants}
                card={installed}
                key={installed.key}
                onClose={panel.close}
              />
            ) : (
              current && (
                <InstallPanel
                  identifier={current}
                  installing={installing === current}
                  key={current}
                  targets={targets}
                  onClose={panel.close}
                  onInstalling={(on) => setInstalling(on ? current : undefined)}
                />
              )
            )}
          </SidePanel>
        }
      >
        <div {...stylex.props(styles.catalog)}>
          <SkillsPage viewportId={SCROLL_ID} />
        </div>
      </PageFrame>
    </SkillsHostProvider>
  );
};

InstallPage.displayName = 'SkillInstallPage';

export default InstallPage;
