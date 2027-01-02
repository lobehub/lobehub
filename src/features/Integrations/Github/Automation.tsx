'use client';

import type { GithubIntegrationPreference } from '@lobechat/types';
import { Block, Flexbox, Icon, Switch, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CircleXIcon,
  GitMergeIcon,
  GlobeIcon,
  LockIcon,
  type LucideIcon,
  MessageSquareTextIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useUserStore } from '@/store/user';
import { preferenceSelectors } from '@/store/user/selectors';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  card: {
    paddingBlock: '2px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  icon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',

    width: '32px',
    height: '32px',
    borderRadius: cssVar.borderRadius,

    color: cssVar.colorTextSecondary,

    backgroundColor: cssVar.colorFillTertiary,
  },
  row: {
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: {
      'default': null,
      ':not(:last-child)': '1px',
    },
    borderBlockEndStyle: {
      'default': null,
      ':not(:last-child)': 'solid',
    },
    borderBlockEndColor: {
      'default': null,
      ':not(:last-child)': cssVar.colorBorderSecondary,
    },
  },
});

type SwitchKey = keyof GithubIntegrationPreference;

/** One glyph per switch, so a row reads at a glance before the title does. */
const ICONS: Record<SwitchKey, LucideIcon> = {
  acceptOnMerge: GitMergeIcon,
  commentOnPrivateRepositories: LockIcon,
  commentOnPublicRepositories: GlobeIcon,
  wakeOnCiFailure: CircleXIcon,
  wakeOnReview: MessageSquareTextIcon,
};

interface SwitchGroup {
  /** Switches whose absent value means on; the rest default to off. */
  defaultOn: SwitchKey[];
  id: 'automation' | 'comments';
  keys: SwitchKey[];
}

const GROUPS: SwitchGroup[] = [
  {
    defaultOn: ['acceptOnMerge', 'wakeOnCiFailure', 'wakeOnReview'],
    id: 'automation',
    keys: ['acceptOnMerge', 'wakeOnCiFailure', 'wakeOnReview'],
  },
  {
    defaultOn: ['commentOnPrivateRepositories'],
    id: 'comments',
    keys: ['commentOnPrivateRepositories', 'commentOnPublicRepositories'],
  },
];

/**
 * What LobeHub does on its own when GitHub reports activity, and what it
 * writes back. The server reads the same preference before acting, so a
 * switch here is the whole opt-out (or opt-in, for public-repo comments).
 */
const Automation = memo(() => {
  const { t } = useTranslation('integration');
  const [isPreferenceInit, preference, updatePreference] = useUserStore((s) => [
    preferenceSelectors.isPreferenceInit(s),
    s.preference.integration?.github,
    s.updatePreference,
  ]);

  const toggle = (key: SwitchKey, next: boolean) =>
    updatePreference({ integration: { github: { ...preference, [key]: next } } });

  return (
    <>
      {GROUPS.map((group) => (
        <Flexbox gap={12} key={group.id}>
          <Flexbox gap={4}>
            <Text strong style={{ fontSize: 16 }}>
              {t(`github.${group.id}.title`)}
            </Text>
            <Text type="secondary">{t(`github.${group.id}.description`)}</Text>
          </Flexbox>
          <Block className={stylex.props(styles.card).className} variant={'filled'}>
            {group.keys.map((key) => {
              const checked = group.defaultOn.includes(key)
                ? preference?.[key] !== false
                : preference?.[key] === true;
              return (
                <Flexbox
                  horizontal
                  align="center"
                  className={stylex.props(styles.row).className}
                  gap={14}
                  key={key}
                >
                  <span {...stylex.props(styles.icon)}>
                    <Icon icon={ICONS[key]} size={ICON_SIZE.md} />
                  </span>
                  <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
                    <Text strong>{t(`github.${group.id}.${key}.title` as any)}</Text>
                    <Text style={{ fontSize: 13 }} type="secondary">
                      {t(`github.${group.id}.${key}.description` as any)}
                    </Text>
                  </Flexbox>
                  <Switch
                    checked={checked}
                    loading={!isPreferenceInit}
                    style={{ flex: 'none', marginInlineStart: 10 }}
                    onChange={(next: boolean) => toggle(key, next)}
                  />
                </Flexbox>
              );
            })}
          </Block>
        </Flexbox>
      ))}
    </>
  );
});

Automation.displayName = 'GithubIntegrationAutomation';

export default Automation;
