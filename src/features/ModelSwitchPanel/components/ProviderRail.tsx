import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { Avatar, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type FC, type KeyboardEvent, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { ProductLogo } from '@/components/Branding/ProductLogo';
import { ProviderIcon } from '@/components/LobeIcons';
import { isCustomBranding } from '@/const/version';

import { type ProviderSummary } from '../types';
import { getRevealScrollTop } from '../utils';

// StyleX resolves `stylex.create` values at build time, so they must be declared in this file.
const RAIL_WIDTH = 48;
const ITEM_SIZE = 36;
const ICON_SIZE = 22;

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

    width: ITEM_SIZE,
    height: ITEM_SIZE,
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
  itemActive: {
    color: cssVar.colorText,
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillSecondary },
  },
  root: {
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    gap: 4,
    alignItems: 'center',

    width: RAIL_WIDTH,
    paddingBlock: 6,
    borderInlineEndWidth: 1,
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: cssVar.colorBorderSecondary,
  },
});

interface ProviderRailProps {
  /** Highlighted provider; `undefined` while a search spans every provider. */
  activeProvider?: string;
  onProviderChange: (provider: string) => void;
  /** Id of the list element the selected tab controls. */
  panelId: string;
  providers: ProviderSummary[];
}

const NAVIGATION_KEYS = new Set(['ArrowDown', 'ArrowUp', 'End', 'Home']);

/** Same logo as the provider's entry in the settings sidebar. */
const ProviderLogo: FC<{ provider: ProviderSummary }> = ({
  provider: { id, logo, name, source },
}) => {
  if (source === 'custom' && logo)
    return (
      <Avatar
        alt={name || id}
        avatar={logo}
        shape={'square'}
        size={ICON_SIZE}
        style={{ borderRadius: 4 }}
      />
    );
  if (isCustomBranding && id === BRANDING_PROVIDER) return <ProductLogo size={24} type={'flat'} />;

  return (
    <ProviderIcon
      provider={id}
      shape={'square'}
      size={ICON_SIZE}
      style={{ borderRadius: 4 }}
      type={'avatar'}
    />
  );
};

/** Left rail of the model switch panel: one icon per provider, like an app's tab bar. */
export const ProviderRail: FC<ProviderRailProps> = ({
  activeProvider,
  onProviderChange,
  panelId,
  providers,
}) => {
  const { t } = useTranslation('components');
  const railRef = useRef<HTMLDivElement>(null);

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
    providers.findIndex((item) => item.id === activeProvider),
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!NAVIGATION_KEYS.has(event.key) || providers.length === 0) return;
    // The rail sits inside a dropdown menu, whose own arrow-key navigation would move focus away.
    event.preventDefault();
    event.stopPropagation();

    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
    const from = current === -1 ? focusIndex : current;
    const count = providers.length;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? count - 1
          : event.key === 'ArrowDown'
            ? (from + 1) % count
            : (from - 1 + count) % count;

    tabs[next]?.focus();
    onProviderChange(providers[next].id);
  };

  return (
    <div
      aria-label={t('ModelSwitchPanel.providerRail')}
      aria-orientation="vertical"
      ref={railRef}
      role="tablist"
      {...stylex.props(styles.root)}
      onKeyDown={handleKeyDown}
    >
      {providers.map((provider, index) => {
        const active = provider.id === activeProvider;

        return (
          <Tooltip key={provider.id} placement="right" title={provider.name}>
            <button
              aria-controls={panelId}
              aria-label={provider.name}
              aria-selected={active}
              role="tab"
              tabIndex={index === focusIndex ? 0 : -1}
              type="button"
              {...stylex.props(styles.item, active && styles.itemActive)}
              onClick={() => onProviderChange(provider.id)}
            >
              <ProviderLogo provider={provider} />
              {active && <span {...stylex.props(styles.indicator)} />}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
};
