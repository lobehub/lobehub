import { Flexbox } from '@lobehub/ui';
import { type ComponentType, type FC, type ReactNode } from 'react';
import { useMemo } from 'react';
import { Rnd } from 'react-rnd';

import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { useBusinessModelPricingPrefetch } from '@/business/client/hooks/useBusinessModelPricing';
import { useEnabledChatModels } from '@/hooks/useEnabledChatModels';
import type { EnabledProviderWithModels } from '@/types/aiProvider';
import { filterHiddenModels } from '@/utils/filterHiddenModels';

import { ENABLE_RESIZING, MAX_WIDTH, SLOT_FOOTER_HEIGHT } from '../const';
import { usePanelSize } from '../hooks/usePanelSize';
import { usePanelWidthConstraints } from '../hooks/usePanelWidthConstraints';
import { styles } from '../styles';
import { resolvePanelHiddenPredicate } from '../utils';
import { List } from './List';
import type { PricingMode } from './ModelDetailPanel';

interface PanelContentProps {
  /** Muted text shown after the active model's name, e.g. its reasoning effort */
  activeSecondaryText?: string;
  enabledList?: EnabledProviderWithModels[];
  /** Pinned below the list across the full panel width; see `ModelSwitchPanelProps.footer`. */
  footer?: ReactNode;
  model?: string;
  ModelItemComponent?: ComponentType<any>;
  notice?: ReactNode;
  onModelChange?: (params: { model: string; provider: string }) => Promise<void>;
  onOpenChange?: (open: boolean) => void;
  pricingMode?: PricingMode;
  provider?: string;
}

export const PanelContent: FC<PanelContentProps> = ({
  ModelItemComponent,
  activeSecondaryText,
  enabledList: enabledListProp,
  footer,
  model: modelProp,
  notice,
  onModelChange: onModelChangeProp,
  onOpenChange,
  pricingMode,
  provider: providerProp,
}) => {
  // Unfiltered on purpose: `List` applies the business guard, keeping models it disables
  // listed (dimmed) while leaving out the ones it hides.
  const chatEnabledList = useEnabledChatModels();
  const enabledList = enabledListProp ?? chatEnabledList;
  const { getModelDisabledReason, isModelHidden } = useBusinessModelListGuard();
  // Size the panel from what `List` will render, so a guard that hides every model still
  // gets the compact empty panel.
  const listedProviderCount = useMemo(
    () =>
      filterHiddenModels(
        enabledList,
        resolvePanelHiddenPredicate(
          isModelHidden,
          ModelItemComponent ? undefined : getModelDisabledReason,
        ),
      ).length,
    [ModelItemComponent, enabledList, getModelDisabledReason, isModelHidden],
  );
  const {
    panelHeight: listPanelHeight,
    panelWidth,
    handlePanelWidthChange,
  } = usePanelSize(listedProviderCount);
  // The footer gets its own room instead of eating into the list. When it wraps to a
  // second row on a narrow panel, the list flex-shrinks and scrolls.
  const panelHeight = footer ? listPanelHeight + SLOT_FOOTER_HEIGHT : listPanelHeight;
  const {
    constrainedWidth,
    maxWidth: constrainedMaxWidth,
    minWidth: constrainedMinWidth,
    probeRef,
  } = usePanelWidthConstraints(panelWidth);

  useBusinessModelPricingPrefetch();

  const content = (
    <>
      {notice && (
        <Flexbox padding={8} style={{ flexShrink: 0 }}>
          {notice}
        </Flexbox>
      )}
      <List
        ModelItemComponent={ModelItemComponent}
        activeSecondaryText={activeSecondaryText}
        enabledList={enabledList}
        model={modelProp}
        pricingMode={pricingMode}
        provider={providerProp}
        onModelChange={onModelChangeProp}
        onOpenChange={onOpenChange}
      />
      {footer && <div className={styles.footer}>{footer}</div>}
    </>
  );

  return (
    <>
      <div
        aria-hidden
        ref={probeRef}
        style={{
          pointerEvents: 'none',
          position: 'absolute',
          visibility: 'hidden',
          width: `min(${MAX_WIDTH}px, var(--available-width, ${MAX_WIDTH}px))`,
        }}
      />
      <Rnd
        disableDragging
        enableResizing={ENABLE_RESIZING}
        // Rnd needs a numeric `size.height`, but a fixed height overflows the top
        // edge when the upward-opening popup meets a short viewport. Pass the
        // clamp through Rnd's own `maxHeight` (a `style.maxHeight` gets overridden
        // by Rnd's internal default) so CSS caps the box to the space base-ui
        // exposes via `--available-height`; the inner list then flex-shrinks and
        // scrolls. Height resize is disabled, so this doesn't fight drag logic.
        maxHeight={`min(${panelHeight}px, var(--available-height, ${panelHeight}px))`}
        // re-resizable cannot parse CSS min() while dragging. Measure Base UI's
        // collision-aware width with the hidden probe and pass numeric bounds so
        // resize remains usable when a foldable or split window narrows the popup.
        maxWidth={constrainedMaxWidth}
        minWidth={constrainedMinWidth}
        position={{ x: 0, y: 0 }}
        size={{ height: panelHeight, width: constrainedWidth }}
        style={{
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          position: 'relative',
        }}
        onResizeStop={(_e, _direction, ref) => {
          handlePanelWidthChange(ref.offsetWidth);
        }}
      >
        {content}
      </Rnd>
    </>
  );
};
