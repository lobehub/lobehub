import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { SettingsIcon, StarIcon } from 'lucide-react';
import {
  type FC,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderLogo } from '@/components/ProviderLogo';
import { densityTokens } from '@/styles/density.stylex';

import { FAVORITES_TAB } from '../hooks/useBuildListItems';
import { type ProviderSummary } from '../types';
import { getRevealScrollTop } from '../utils';

// StyleX resolves `stylex.create` values at build time, so they must be declared in this file.

const styles = stylex.create({
  indicator: {
    position: 'absolute',
    insetBlock: 8,
    insetInlineEnd: -6,
    width: 3,
    borderRadius: 2,
    backgroundColor: cssVar.colorPrimary,
  },
  item: {
    cursor: 'pointer',

    position: 'relative',

    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    width: densityTokens['--lobe-density-row-height'],
    height: densityTokens['--lobe-density-row-height'],
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,

    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },

    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    outlineStyle: { 'default': 'none', ':focus-visible': 'solid' },
    outlineWidth: 2,
    outlineOffset: -2,
    outlineColor: cssVar.colorPrimaryBorder,
  },
  divider: {
    flexShrink: 0,
    width: '60%',
    height: 1,
    marginBlock: densityTokens['--lobe-density-space2xs'],
    backgroundColor: cssVar.colorBorderSecondary,
  },
  itemActive: {
    color: cssVar.colorText,
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillSecondary },
  },
  root: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    gap: densityTokens['--lobe-density-space2xs'],
    alignItems: 'center',

    width: `calc(${densityTokens['--lobe-density-row-height']} + 12px)`,
    paddingBlock: densityTokens['--lobe-density-space-xs'],
    borderInlineEndWidth: 1,
    borderInlineEndStyle: 'solid',
    // Same divider as the footer: colorBorderSecondary vanishes against the dark popup
    borderInlineEndColor: cssVar.colorSplit,
  },
  tabs: {
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space2xs'],
    alignItems: 'center',

    width: '100%',
    minHeight: 0,
  },
});

interface ProviderRailProps {
  /**
   * Highlighted tab, a provider id or `FAVORITES_TAB`; `undefined` while a search spans every
   * provider.
   */
  activeProvider?: string;
  /** Opens the provider settings page; the settings button is pinned to the rail's bottom. */
  onOpenSettings: () => void;
  onProviderChange: (provider: string) => void;
  /** Id of the list element the selected tab controls. */
  panelId: string;
  providers: ProviderSummary[];
  /** Puts a Favorites tab above the providers. */
  showFavorites?: boolean;
  /**
   * Whether to list tabs at all. A single provider without Favorites leaves nothing to switch
   * between, but the rail still carries the settings button.
   */
  showTabs?: boolean;
}

interface RailTab {
  icon: ReactNode;
  id: string;
  name: string;
}

const NAVIGATION_KEYS = new Set(['ArrowDown', 'ArrowUp', 'End', 'Home']);

/**
 * Left rail of the model switch panel: one icon per provider, like an app's tab bar, below an
 * optional Favorites tab.
 */
export const ProviderRail: FC<ProviderRailProps> = ({
  activeProvider,
  onOpenSettings,
  onProviderChange,
  panelId,
  providers,
  showFavorites,
  showTabs = true,
}) => {
  const { t } = useTranslation('components');
  const railRef = useRef<HTMLDivElement>(null);
  const allTabs: RailTab[] = [
    ...(showFavorites
      ? [
          {
            icon: <Icon icon={StarIcon} size={ICON_SIZE.md} />,
            id: FAVORITES_TAB,
            name: t('ModelSwitchPanel.favorites'),
          },
        ]
      : []),
    ...providers.map((provider) => ({
      icon: <ProviderLogo {...provider} />,
      id: provider.id,
      name: provider.name,
    })),
  ];
  const tabs = showTabs ? allTabs : [];

  // The panel opens on the current model's provider, which sits below the rail's fold when many
  // providers are enabled. Scroll only the rail, and leave an already-visible selection in place.
  useLayoutEffect(() => {
    const rail = railRef.current;
    const tab = rail?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!rail || !tab) return;

    rail.scrollTop = getRevealScrollTop(
      rail.getBoundingClientRect(),
      tab.getBoundingClientRect(),
      rail.scrollTop,
    );
  }, [activeProvider]);

  // Roving tab stop: Tab enters the rail on the selected provider (the first one while a search
  // spans them all), and the arrow keys move between providers, as a vertical tablist does.
  const focusIndex = Math.max(
    0,
    tabs.findIndex((item) => item.id === activeProvider),
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!NAVIGATION_KEYS.has(event.key) || tabs.length === 0) return;
    // The rail sits inside a dropdown menu, whose own arrow-key navigation would move focus away.
    event.preventDefault();
    event.stopPropagation();

    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const from = current === -1 ? focusIndex : current;
    const count = tabs.length;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? count - 1
          : event.key === 'ArrowDown'
            ? (from + 1) % count
            : (from - 1 + count) % count;

    buttons[next]?.focus();
    onProviderChange(tabs[next].id);
  };

  const settingsLabel = t('ModelSwitchPanel.settings');

  return (
    <div {...stylex.props(styles.root)}>
      <div
        aria-label={t('ModelSwitchPanel.providerRail')}
        aria-orientation="vertical"
        ref={railRef}
        role="tablist"
        {...stylex.props(styles.tabs)}
        onKeyDown={handleKeyDown}
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeProvider;

          return (
            <Fragment key={tab.id}>
              <Tooltip placement="right" title={tab.name}>
                <button
                  aria-controls={panelId}
                  aria-label={tab.name}
                  aria-selected={active}
                  role="tab"
                  tabIndex={index === focusIndex ? 0 : -1}
                  type="button"
                  {...stylex.props(styles.item, active && styles.itemActive)}
                  onClick={() => onProviderChange(tab.id)}
                >
                  {tab.icon}
                  {active && <span {...stylex.props(styles.indicator)} />}
                </button>
              </Tooltip>
              {/* Sets the user's own list apart from the providers below it. */}
              {tab.id === FAVORITES_TAB && providers.length > 0 && (
                <div aria-hidden {...stylex.props(styles.divider)} />
              )}
            </Fragment>
          );
        })}
      </div>
      <Tooltip placement="right" title={settingsLabel}>
        <button
          aria-label={settingsLabel}
          type="button"
          {...stylex.props(styles.item)}
          onClick={onOpenSettings}
        >
          <Icon icon={SettingsIcon} size={ICON_SIZE.md} />
        </button>
      </Tooltip>
    </div>
  );
};
