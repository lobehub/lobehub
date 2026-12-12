import { createStaticStyles, cssVar } from '@lobehub/ui';

import { densityVars } from '@/styles/densityVars';

/**
 * Shared look for the task-side execution chips (environment + working
 * directory) and their popover rows.
 *
 * They live in one module for the reason the chat side keeps `gitChipStyles`:
 * the two chips sit next to each other in the same bar, so any drift between
 * two copies of these rules reads as a rendering bug rather than a choice.
 */
export const taskExecutionStyles = createStaticStyles(({ css }) => ({
  /**
   * The compact chip used in the create composer's action bar. A caller that
   * wants its own row idiom (the task detail's properties rail does) passes a
   * class of its own instead — the two then never fight over the same box,
   * which inline sizing and a caller class would.
   */
  chip: css`
    flex: none;

    height: 24px;
    padding-block: 3px;
    padding-inline: ${densityVars.spaceSm};

    font-size: 12px;
    color: ${cssVar.colorTextSecondary};
    white-space: nowrap;

    html[data-density='compact'] & {
      height: 22px;
    }
  `,
  iconSlot: css`
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 16px;
  `,
  chipLabel: css`
    overflow: hidden;
    max-width: 160px;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  /**
   * The directory axis' trigger — deliberately NOT the chip the run location
   * wears.
   *
   * Where a run goes is the task's one real decision; the directory follows from
   * that target and only shows once the task stops following the agent. Giving
   * the two the same weight reads as two equal choices. This is the muted text affordance the
   * chat composer's own directory / repo pickers use, so the two surfaces agree
   * on the hierarchy as well.
   */
  directoryTrigger: css`
    cursor: pointer;

    display: flex;
    flex: none;
    gap: 6px;
    align-items: center;

    min-width: 0;
    padding-block: 2px;
    padding-inline: 6px;
    border-radius: 4px;

    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
    white-space: nowrap;

    transition: background 0.2s;

    &:hover {
      background: ${cssVar.colorFillTertiary};
    }
  `,
  check: css`
    flex: none;
    margin-inline-start: auto;
    color: ${cssVar.colorPrimary};
  `,
  /** Provenance tag on a directory row (the device's own default). */
  badge: css`
    flex: none;

    padding-inline: 5px;
    border-radius: 999px;

    font-size: 10px;
    line-height: 15px;
    color: ${cssVar.colorTextTertiary};

    background: ${cssVar.colorFillSecondary};
  `,
  /**
   * Slot for the design-system checkbox in a clickable row: the ROW is the
   * control, so the box must not take the click a second time.
   */
  checkboxSlot: css`
    pointer-events: none;
    display: inline-flex;
    flex: none;
  `,
  /** What "follow the agent" resolves to, under the switch's description. */
  followSummary: css`
    min-width: 0;
    padding-block-start: 2px;
    font-size: 11px;
    color: ${cssVar.colorTextTertiary};
  `,
  /** The "follow the agent" row: a label block and its switch, aligned with the picker rows. */
  switchRow: css`
    padding-block: 6px;
    padding-inline: 8px;
  `,
  emptyHint: css`
    padding-block: ${densityVars.contentGap};
    padding-inline: 8px;

    font-size: 12px;
    color: ${cssVar.colorTextQuaternary};
    text-align: center;
  `,
  hintValue: css`
    overflow: hidden;
    max-width: 200px;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  icon: css`
    flex: none;
    color: ${cssVar.colorTextTertiary};
  `,
  /**
   * A trigger the caller may not use (no edit permission, or the agent's
   * execution environment is author-fixed). Dimmed and cursor-stopped so a chip
   * that cannot open its picker does not read as one that can.
   */
  triggerDisabled: css`
    cursor: not-allowed;
    opacity: 0.55;

    &:hover {
      background: transparent;
    }
  `,
  /**
   * A picker row. Rendered on a native `<button>` (see `TaskPickerOption`), so
   * the reset below is what keeps it looking like the plain row it replaced:
   * without it the platform's button chrome, centring and font would show
   * through the popover.
   *
   * No focus style here: the design system draws one global keyboard ring
   * (`ConfigProvider` installs it) around whatever is focused, so a local
   * outline would only draw a second ring inside it.
   */
  row: css`
    cursor: pointer;

    display: block;

    box-sizing: border-box;
    width: 100%;
    padding-block: 6px;
    padding-inline: 8px;
    border: none;
    border-radius: ${cssVar.borderRadius};

    font: inherit;
    color: inherit;
    text-align: start;

    background: transparent;

    transition: background-color 0.2s;

    &:hover {
      background: ${cssVar.colorFillTertiary};
    }

    &:disabled {
      cursor: not-allowed;
    }
  `,
  rowActive: css`
    background: ${cssVar.colorFillSecondary};
  `,
  rowDesc: css`
    overflow: hidden;

    font-size: 11px;
    color: ${cssVar.colorTextDescription};
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  rowTitle: css`
    overflow: hidden;

    font-size: 13px;
    font-weight: 500;
    color: ${cssVar.colorText};
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  scroll: css`
    overflow-y: auto;
    max-height: 320px;
  `,
  sectionTitle: css`
    padding-block: 6px 2px;
    padding-inline: 8px;

    font-size: 11px;
    font-weight: 500;
    color: ${cssVar.colorTextQuaternary};
  `,
}));
