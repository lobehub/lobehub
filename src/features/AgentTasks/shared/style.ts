import { createStaticStyles } from '@lobehub/ui';

import { densityVars } from '@/styles/densityVars';

export const styles = createStaticStyles(({ css, cssVar }) => ({
  breadcrumb: css`
    overflow: hidden;
    min-width: 0;

    ol {
      flex-wrap: nowrap;
      align-items: center;
      min-width: 0;
    }

    li {
      overflow: hidden;
      display: flex;
      flex-shrink: 1;
      align-items: center;

      min-width: 0;
    }

    li > [aria-hidden='true'] {
      overflow: visible;
      flex-shrink: 0;
      min-width: auto;
      margin-inline: 2px;
    }

    li > :not([aria-hidden='true']) {
      overflow: hidden;
      display: flex;
      align-items: center;

      min-width: 0;
      padding-block: 2px;
      padding-inline: 6px;
      border-radius: ${cssVar.borderRadius};
    }
  `,

  subtaskTreeTitle: css`
    font-size: ${densityVars.fontSize};
    color: ${cssVar.colorTextSecondary};
  `,

  /**
   * One line of the activity timeline. The rail is drawn per line so a run of
   * lines joins up; the first and last line of a run only draw their inner
   * half, so the rail starts and ends at a mark.
   */
  activityLine: css`
    position: relative;

    /*
     * Fixed 16px start padding puts the 16px mark's centre at 24px (matching
     * the 24px avatar inside 12px-padded cards across both density modes) and
     * keeps the hairline rail at 23.5px dead-centre on every mark.
     */
    padding-block: 4px;
    padding-inline-start: 16px;

    &::before {
      content: '';

      position: absolute;
      inset-block: 0;
      inset-inline-start: 23.5px;

      width: 1px;

      background: ${cssVar.colorBorderSecondary};
    }

    &:first-child::before {
      inset-block-start: 50%;
    }

    &:last-child::before {
      inset-block-end: 50%;
    }

    &:only-child::before {
      display: none;
    }
  `,

  /** The 16px mark on the rail: a type icon or a face. Opaque so it covers the rail. */
  activityMark: css`
    position: relative;
    z-index: 1;

    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: 16px;
    height: 16px;
    border-radius: 50%;

    background: ${cssVar.colorBgContainer};
  `,

  /** A run of adjacent lines; cancels the feed's card gap so they sit tight. */
  activityTimeline: css`
    margin-block: -4px;
  `,

  activityAvatar: css`
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: 24px;
    height: 24px;
    border-radius: 50%;

    color: ${cssVar.colorTextQuaternary};

    background: ${cssVar.colorFillTertiary};
  `,

  commentCard: css`
    position: relative;

    .comment-actions {
      opacity: 0;
      transition: opacity 0.15s ease;
    }

    &:hover .comment-actions,
    &:focus-within .comment-actions {
      opacity: 1;
    }
  `,

  commentActions: css`
    position: absolute;
    inset-block-start: 8px;
    inset-inline-end: 8px;
  `,

  profileAuthorName: css`
    cursor: pointer;
    transition: color 0.15s ease;

    &:hover {
      color: ${cssVar.colorText};
    }
  `,

  commentInputCard: css`
    padding-block: 6px;
    padding-inline: 12px;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainerSecondary};

    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;

    &:hover {
      border-color: ${cssVar.colorBorder};
      background: ${cssVar.colorBgContainer};
    }

    &:focus-within {
      border-color: ${cssVar.colorBorder};
      background: ${cssVar.colorBgContainer};
    }
  `,
}));
