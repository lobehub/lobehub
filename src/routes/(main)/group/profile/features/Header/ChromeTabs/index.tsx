'use client';

import {
  createStaticStyles,
  cx,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Tooltip,
} from '@lobehub/ui';
import { Plus } from 'lucide-react';
import { type ReactNode } from 'react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { densityVars } from '@/styles/densityVars';

const styles = createStaticStyles(({ css, cssVar: cv }) => ({
  addButton: css`
    cursor: pointer;

    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: ${densityVars.iconBox};
    height: ${densityVars.iconBox};
    border-radius: ${densityVars.radius};

    color: ${cv.colorTextTertiary};

    background: transparent;

    transition: all 0.2s;

    &:hover {
      color: ${cv.colorTextSecondary};
      background: ${cv.colorFillTertiary};
    }
  `,
  addButtonDisabled: css`
    cursor: not-allowed;
    color: ${cv.colorTextQuaternary};

    &:hover {
      color: ${cv.colorTextQuaternary};
      background: transparent;
    }
  `,
  container: css`
    display: flex;
    gap: 2px;
    align-items: center;
  `,
  externalTag: css`
    flex-shrink: 0;

    padding-block: 1px;
    padding-inline: 4px;
    border-radius: 4px;

    font-size: 10px;
    line-height: 1.2;

    background: ${cv.colorFillSecondary};
  `,
  tab: css`
    cursor: pointer;

    display: flex;
    flex-shrink: 0;
    gap: 6px;
    align-items: center;

    height: ${densityVars.controlHeight};
    padding-block: 4px;
    padding-inline: ${densityVars.contentGap};
    border-radius: ${densityVars.radius};

    font-size: ${densityVars.fontSize};

    color: ${cv.colorTextTertiary};

    background: transparent;

    transition: all 0.2s;

    &:hover {
      color: ${cv.colorTextSecondary};
      background: ${cv.colorFillTertiary};
    }
  `,
  tabActive: css`
    color: ${cv.colorText};
    background: ${cv.colorFillTertiary};

    &:hover {
      color: ${cv.colorText};
      background: ${cv.colorFillTertiary};
    }
  `,
  tabTitle: css`
    overflow: hidden;

    max-width: 120px;

    font-size: 13px;
    line-height: 1.3;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
}));

export interface ChromeTabItem {
  avatar?: string;
  backgroundColor?: string;
  icon?: ReactNode;
  id: string;
  isExternal?: boolean;
  title: string;
}

interface ChromeTabsProps {
  activeId: string;
  addDisabled?: boolean;
  addDisabledReason?: string;
  /**
   * When provided, the add button becomes a dropdown trigger showing these items.
   * Otherwise it falls back to calling `onAdd` directly on click.
   */
  addMenuItems?: DropdownItem[];
  items: ChromeTabItem[];
  onAdd?: () => void;
  onChange: (id: string) => void;
}

const ChromeTabs = memo<ChromeTabsProps>(
  ({ items, activeId, onChange, onAdd, addMenuItems, addDisabled, addDisabledReason }) => {
    const { t } = useTranslation('chat');
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
      if (!containerRef.current || !activeId) return;

      const activeTab = containerRef.current.querySelector(`[data-tab-id="${activeId}"]`);
      if (!activeTab) return;

      const containerRect = containerRef.current.getBoundingClientRect();
      const tabRect = activeTab.getBoundingClientRect();

      const isVisible = tabRect.left >= containerRect.left && tabRect.right <= containerRect.right;

      if (!isVisible) {
        activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    }, [activeId]);

    return (
      <div className={styles.container} ref={containerRef}>
        {items.map((item) => {
          const isActive = item.id === activeId;

          return (
            <div
              className={cx(styles.tab, isActive && styles.tabActive)}
              data-tab-id={item.id}
              key={item.id}
              onClick={() => onChange(item.id)}
            >
              <Flexbox horizontal align="center" gap={6}>
                {item.icon || (
                  <AgentAvatar
                    agentId={item.id}
                    avatar={item.avatar}
                    background={item.backgroundColor}
                    name={item.title}
                    size={18}
                  />
                )}
                <span className={styles.tabTitle}>{item.title}</span>
                {item.isExternal && (
                  <span className={styles.externalTag}>{t('group.profile.external')}</span>
                )}
              </Flexbox>
            </div>
          );
        })}
        {(addMenuItems || onAdd) &&
          (addMenuItems ? (
            <DropdownMenu
              disabled={addDisabled}
              items={addMenuItems}
              nativeButton={false}
              placement="bottomLeft"
              trigger={['click']}
            >
              <div
                className={cx(styles.addButton, addDisabled && styles.addButtonDisabled)}
                title={addDisabled ? addDisabledReason : undefined}
              >
                <Plus size={ICON_SIZE.md} />
              </div>
            </DropdownMenu>
          ) : (
            <Tooltip title={addDisabled ? addDisabledReason : undefined}>
              <div
                className={cx(styles.addButton, addDisabled && styles.addButtonDisabled)}
                onClick={() => {
                  if (addDisabled) return;
                  onAdd?.();
                }}
              >
                <Plus size={ICON_SIZE.md} />
              </div>
            </Tooltip>
          ))}
      </div>
    );
  },
);

export default ChromeTabs;
