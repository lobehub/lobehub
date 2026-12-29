'use client';

import { Button, Flexbox, Markdown, Text, toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton } from '@/components/Skeleton/SkillPage';
import { useMarketSkillInstall } from '@/features/Marketplace/Skills/useMarketSkillInstall';
import { useDiscoverStore } from '@/store/discover';
import { skillSelectors } from '@/store/discover/selectors';
import { useToolStore } from '@/store/tool';
import { agentSkillsSelectors } from '@/store/tool/selectors';
import { parseSkillMarkdownFrontmatter } from '@/utils/skillMarkdown';

import AccessSwitches from './AccessSwitches';
import PanelHero from './PanelHero';
import { PanelContent } from './SidePanel';
import type { InstallTargets } from './useInstallTargets';

interface InstallPanelProps {
  identifier: string;
  /** Set from the click until everyone picked has the skill. */
  installing: boolean;
  onClose: () => void;
  onInstalling: (installing: boolean) => void;
  targets: InstallTargets;
}

/** A Market skill before it is installed: what it does, and who gets it. */
const InstallPanel = ({
  identifier,
  installing,
  onClose,
  onInstalling,
  targets,
}: InstallPanelProps) => {
  const { t, i18n } = useTranslation('setting');
  const { isLoading, queryKey } = useDiscoverStore((s) => s.useFetchSkillDetail)({ identifier });
  const detail = useDiscoverStore(skillSelectors.skillDetail(queryKey));
  const { error, install } = useMarketSkillInstall(identifier);
  const name = detail?.name ?? identifier;

  const run = async () => {
    onInstalling(true);
    try {
      if (!(await install())) return;
      const skill = agentSkillsSelectors
        .getMarketAgentSkills(useToolStore.getState())
        .find((item) => item.identifier === identifier);
      if (skill && (await targets.give([skill])))
        toast.success(t('skillCenter.install.done', { name }));
    } finally {
      onInstalling(false);
    }
  };

  const facts = [
    detail?.author?.name,
    !!detail?.installCount &&
      t('skillCenter.install.count', {
        count: detail.installCount,
        number: new Intl.NumberFormat(i18n.language, { notation: 'compact' }).format(
          detail.installCount,
        ),
      }),
  ].filter(Boolean);

  return (
    <PanelContent
      title={name}
      footer={
        <>
          <Text fontSize={13} style={{ flex: 1 }} type={error ? 'danger' : 'secondary'}>
            {error
              ? t('market.skills.installFailed')
              : targets.count > 0
                ? t('skillCenter.install.ready', { count: targets.count })
                : t('skillCenter.install.libraryOnly')}
          </Text>
          <Button loading={installing} type={'primary'} onClick={() => void run()}>
            {t('market.skills.install')}
          </Button>
        </>
      }
      onClose={onClose}
    >
      <Flexbox gap={20} padding={16}>
        <PanelHero
          category={detail?.category}
          description={detail?.description}
          name={identifier}
          title={name}
        >
          {facts.length > 0 && (
            <Text fontSize={12} type={'secondary'}>
              {facts.join(' · ')}
            </Text>
          )}
        </PanelHero>
        <AccessSwitches
          installing
          agents={targets.agents}
          assistantIds={targets.assistantIds}
          assistants={targets.assistants}
          disabled={installing}
          onAssistant={targets.setAssistant}
          onLocalAgent={targets.setLocalAgent}
        />
        {detail?.content ? (
          <Flexbox gap={12}>
            <Text fontSize={12} type={'secondary'}>
              {t('skillCenter.panel.content')}
            </Text>
            <Markdown fontSize={14} variant={'chat'}>
              {parseSkillMarkdownFrontmatter(detail.content).body}
            </Markdown>
          </Flexbox>
        ) : (
          isLoading && (
            <DelayedFallback>
              <SkillContentSkeleton />
            </DelayedFallback>
          )
        )}
      </Flexbox>
    </PanelContent>
  );
};

InstallPanel.displayName = 'SkillInstallPanel';

export default InstallPanel;
