'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { Fragment, useEffect, useState } from 'react';

import { useCodingPlansTab } from '@/business/client/hooks/useCodingPlansTab';
import NavHeader from '@/features/NavHeader';
import SettingContainer from '@/features/Setting/SettingContainer';
import { useSettingsAnchorScroll } from '@/features/SettingsSearch/anchor';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { SettingsTabs } from '@/store/global/initialState';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { componentMap } from './componentMap';
import { getSettingsContainerMaxWidth, MOBILE_PADDED_TABS, OWN_FRAME_TABS } from './ownFrameTabs';
import { SettingsPageActionsContext, SettingsPageActionsRow } from './SettingsPageActions';
import { useSettingsTabTitle } from './tabTitles';

const REDIRECT_MAP: Record<string, string> = {
  [SettingsTabs.Common]: SettingsTabs.Appearance,
  [SettingsTabs.ChatAppearance]: SettingsTabs.Conversation,
  [SettingsTabs.Agent]: SettingsTabs.ServiceModel,
  [SettingsTabs.TTS]: SettingsTabs.ServiceModel,
  [SettingsTabs.Image]: SettingsTabs.ServiceModel,
};

interface SettingsContentProps {
  activeTab?: string;
  mobile?: boolean;
}

const SettingsContent = ({ mobile, activeTab }: SettingsContentProps) => {
  const enableBusinessFeatures = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const navigate = useWorkspaceAwareNavigate();
  const codingPlansTab = useCodingPlansTab();
  // The optional business tab is titled by its slot; the rest by static copy.
  const staticTitle = useSettingsTabTitle(activeTab);
  const title = activeTab === SettingsTabs.CodingPlans ? codingPlansTab?.label : staticTitle;
  const [pageActions, setPageActions] = useState<HTMLElement | null>(null);

  useSettingsAnchorScroll();

  useEffect(() => {
    if (activeTab && REDIRECT_MAP[activeTab]) {
      // Personal-only redirect: legacy URL aliases (common, agent, tts, image,
      // chat-appearance) map to personal-settings tabs. `escape: true` keeps the
      // user in personal context even when a workspace happens to be active.
      navigate(`/settings/${REDIRECT_MAP[activeTab]}`, { escape: true, replace: true });
    }
  }, [activeTab, navigate]);

  const renderComponent = (tab: string) => {
    const Component = componentMap[tab as keyof typeof componentMap] || componentMap.appearance;
    if (!Component) return null;

    // The shared navigation header (desktop) or the mobile layout header shows
    // the tab title, so no tab draws a second, in-page title.
    const componentProps: { mobile?: boolean; showSettingHeader?: boolean } = {
      showSettingHeader: false,
    };
    if (
      [
        SettingsTabs.About,
        SettingsTabs.Devices,
        SettingsTabs.ServiceModel,
        SettingsTabs.Provider,
        SettingsTabs.Profile,
        SettingsTabs.Stats,
        SettingsTabs.Usage,
        SettingsTabs.Creds,
        SettingsTabs.Security,
        ...(enableBusinessFeatures
          ? [
              SettingsTabs.Plans,
              SettingsTabs.Credits,
              SettingsTabs.Billing,
              SettingsTabs.Invoices,
              SettingsTabs.Referral,
            ]
          : []),
      ].includes(tab as any)
    ) {
      componentProps.mobile = mobile;
    }

    return <Component {...componentProps} />;
  };

  if (activeTab && REDIRECT_MAP[activeTab]) return null;

  if (mobile) {
    const tab = activeTab ?? SettingsTabs.Profile;
    const content = renderComponent(tab);
    if (!MOBILE_PADDED_TABS.has(tab)) return content;
    return (
      <Flexbox gap={24} padding={16} width={'100%'}>
        {content}
      </Flexbox>
    );
  }

  return (
    <>
      {Object.keys(componentMap).map((tabKey) => {
        if (activeTab !== tabKey) return null;
        const content = renderComponent(tabKey);
        if (OWN_FRAME_TABS.has(tabKey)) return <Fragment key={tabKey}>{content}</Fragment>;
        return (
          <Fragment key={tabKey}>
            <NavHeader styles={{ center: { alignItems: 'center' } }}>
              {title && <Text weight={500}>{title}</Text>}
            </NavHeader>
            <SettingsPageActionsContext value={pageActions}>
              <SettingContainer
                maxWidth={getSettingsContainerMaxWidth(tabKey)}
                paddingBlock={'24px 128px'}
                paddingInline={24}
              >
                {/* Page actions sit in the content column so they align with the body. */}
                <SettingsPageActionsRow ref={setPageActions} />
                {content}
              </SettingContainer>
            </SettingsPageActionsContext>
          </Fragment>
        );
      })}
    </>
  );
};

export default SettingsContent;
