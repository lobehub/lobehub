import * as stylex from '@stylexjs/stylex';
import { Command } from 'cmdk';
import { type ComponentProps, type ReactNode } from 'react';
import { cloneElement, isValidElement, memo } from 'react';

import { useCommandMenuContext } from '../CommandMenuContext';
import { styles } from '../styles';
import { hasActiveCommandQuery } from '../utils/searchFilters';

type BaseCommandItemProps = Omit<ComponentProps<typeof Command.Item>, 'children' | 'title'> & {
  /**
   * Hide the item from default view but keep it searchable
   * When true, the item won't show in the default list but will appear in search results
   */
  unpinned?: boolean;
};

type SimpleCommandItemProps = BaseCommandItemProps & {
  children: ReactNode;
  icon: ReactNode;
  variant?: 'simple';
};

type DetailedCommandItemProps = BaseCommandItemProps & {
  description?: ReactNode;
  icon?: ReactNode;
  multilineDescription?: boolean;
  title: ReactNode;
  trailingLabel?: ReactNode;
  variant: 'detailed';
};

type CommandItemProps = SimpleCommandItemProps | DetailedCommandItemProps;

/**
 * Wrapper component for Command.Item that centralizes style management
 */
const CommandItem = memo<CommandItemProps>((props) => {
  const { search } = useCommandMenuContext();

  // Unpinned items stay hidden for an empty input or a bare `>` command prefix
  const shouldRender = props.unpinned ? hasActiveCommandQuery(search) : true;

  if (!shouldRender) {
    return null;
  }

  if (props.variant === 'detailed') {
    const {
      icon,
      title,
      description,
      multilineDescription,
      trailingLabel,
      unpinned: _unpinned,
      ...itemProps
    } = props;
    return (
      <Command.Item {...itemProps}>
        <div {...stylex.props(styles.itemContent, multilineDescription && styles.itemContentTop)}>
          {icon && (
            <div {...stylex.props(styles.itemIcon, multilineDescription && styles.itemIconTop)}>
              {icon}
            </div>
          )}
          <div {...stylex.props(styles.itemDetails)}>
            <div {...stylex.props(styles.itemTitle)}>{title}</div>
            {description && (
              <div
                {...stylex.props(
                  multilineDescription ? styles.itemDescriptionMultiline : styles.itemDescription,
                )}
              >
                {description}
              </div>
            )}
          </div>
          {trailingLabel && (
            <div {...stylex.props(styles.itemType, multilineDescription && styles.itemTypeTop)}>
              {trailingLabel}
            </div>
          )}
        </div>
      </Command.Item>
    );
  }

  // Simple variant (default)

  const { icon, children, unpinned: _unpinned, ...itemProps } = props;

  // Clone the icon element and add the icon className if it's a valid React element
  const iconWithClass =
    isValidElement(icon) && typeof icon.type !== 'string'
      ? cloneElement(icon, { className: stylex.props(styles.icon).className } as never)
      : icon;

  return (
    <Command.Item {...itemProps}>
      {iconWithClass}
      <div {...stylex.props(styles.itemContent)}>
        <div {...stylex.props(styles.itemLabel)}>{children}</div>
      </div>
    </Command.Item>
  );
});

CommandItem.displayName = 'CommandItem';

export default CommandItem;
