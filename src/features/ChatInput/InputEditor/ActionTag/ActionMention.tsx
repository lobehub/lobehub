import { Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import * as stylex from '@stylexjs/stylex';
import { KeyRoundIcon, TargetIcon, TerminalIcon, WrenchIcon } from 'lucide-react';
import type { FC, MouseEvent } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { styles } from './style';
import type { ActionTagCategory, ActionTagType } from './types';
import { GOAL_COMMAND_TYPE } from './types';

export interface ActionMentionProps {
  category: ActionTagCategory;
  /**
   * Render the tag as interactive (pointer cursor + hover affordance + a
   * "click to view" tooltip hint). Defaults to `!!onClick`; pass it explicitly
   * when the click is handled elsewhere (e.g. the editor's Lexical CLICK_COMMAND
   * rather than a React `onClick`).
   */
  clickable?: boolean;
  /**
   * The tag's own description (e.g. a project skill's frontmatter description).
   * Replaces the generic category description in the tooltip when present.
   */
  description?: string;
  label: string;
  onClick?: () => void;
  /**
   * The tag's own type, used only to pick a more specific icon than the
   * category's default (a goal is not a terminal command).
   */
  type?: ActionTagType;
}

const CATEGORY_ICON: Record<ActionTagCategory, FC<any>> = {
  agentSkill: SkillsIcon,
  command: TerminalIcon,
  credential: KeyRoundIcon,
  projectSkill: SkillsIcon,
  skill: SkillsIcon,
  tool: WrenchIcon,
};

// Per-type icon overrides, applied before the category default.
const TYPE_ICON: Record<string, FC<any>> = {
  [GOAL_COMMAND_TYPE]: TargetIcon,
};

const CATEGORY_I18N_KEY: Record<ActionTagCategory, string> = {
  agentSkill: 'actionTag.category.agentSkill',
  command: 'actionTag.category.command',
  credential: 'actionTag.category.credential',
  projectSkill: 'actionTag.category.projectSkill',
  skill: 'actionTag.category.skill',
  tool: 'actionTag.category.tool',
};

const CATEGORY_TOOLTIP_I18N_KEY: Record<ActionTagCategory, string> = {
  agentSkill: 'actionTag.tooltip.agentSkill',
  command: 'actionTag.tooltip.command',
  credential: 'actionTag.tooltip.credential',
  projectSkill: 'actionTag.tooltip.projectSkill',
  skill: 'actionTag.tooltip.skill',
  tool: 'actionTag.tooltip.tool',
};

const CATEGORY_STYLE_KEY: Record<
  ActionTagCategory,
  'agentSkillTag' | 'commandTag' | 'credentialTag' | 'projectSkillTag' | 'skillTag' | 'toolTag'
> = {
  agentSkill: 'agentSkillTag',
  command: 'commandTag',
  credential: 'credentialTag',
  projectSkill: 'projectSkillTag',
  skill: 'skillTag',
  tool: 'toolTag',
};

export const ActionMention = memo<ActionMentionProps>(
  ({ category, label, description, clickable, onClick, type }) => {
    const { t } = useTranslation('editor');

    const categoryLabel = t(CATEGORY_I18N_KEY[category] as any);
    const categoryDescription = t(CATEGORY_TOOLTIP_I18N_KEY[category] as any);
    const IconComponent = (type && TYPE_ICON[type]) || CATEGORY_ICON[category];
    const styleKey = CATEGORY_STYLE_KEY[category];

    const isClickable = clickable ?? !!onClick;
    const tooltipDescription = description || categoryDescription;

    const handleClick = onClick
      ? (event: MouseEvent<HTMLSpanElement>) => {
          event.stopPropagation();
          onClick();
        }
      : undefined;

    return (
      <Tooltip
        title={
          <Flexbox gap={2}>
            <div style={{ fontWeight: 500 }}>{label}</div>
            <div style={{ opacity: 0.65 }}>{categoryLabel}</div>
            {tooltipDescription && <div>{tooltipDescription}</div>}
            {isClickable && (
              <div style={{ opacity: 0.65 }}>{t('actionTag.tooltip.clickToView')}</div>
            )}
          </Flexbox>
        }
      >
        <span
          onClick={handleClick}
          {...stylex.props(styles.actionTag, styles[styleKey], isClickable && styles.clickable)}
        >
          <Icon className={stylex.props(styles.actionTagIcon).className} icon={IconComponent} />
          <span {...stylex.props(styles.actionTagLabel)}>{label}</span>
        </span>
      </Tooltip>
    );
  },
);

ActionMention.displayName = 'ActionMention';
