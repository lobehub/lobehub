import { Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BanIcon, CheckIcon, HandIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { ConnectorToolPermission } from '@/database/schemas';
import type { ConnectorTool } from '@/store/tool/slices/connector';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  btn: {
    cursor: 'pointer',

    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',

    width: '28px',
    height: '28px',
    borderRadius: '6px',

    color: {
      'default': cssVar.colorTextQuaternary,
      ':hover': cssVar.colorText,
    },

    backgroundColor: {
      'default': null,
      ':hover': cssVar.colorFillSecondary,
    },

    transition: 'color 0.15s, background 0.15s',
  },
  btnActive: {
    color: {
      'default': cssVar.colorPrimary,
      ':hover': cssVar.colorPrimary,
    },
    backgroundColor: {
      'default': cssVar.colorPrimaryBg,
      ':hover': cssVar.colorPrimaryBgHover,
    },
  },
  btnDisabled: {
    pointerEvents: 'none',
  },
  description: {
    overflow: 'hidden',

    fontSize: '11px',
    lineHeight: 1.4,
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  nameCell: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
  },
  row: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',

    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: {
      'default': '1px',
      ':last-child': 'medium',
    },
    borderBlockEndStyle: {
      'default': 'solid',
      ':last-child': 'none',
    },
    borderBlockEndColor: {
      'default': cssVar.colorBorderSecondary,
      ':last-child': 'currentcolor',
    },

    backgroundColor: {
      'default': null,
      ':hover': cssVar.colorFillQuaternary,
    },
  },
  toolName: {
    overflow: 'hidden',

    fontFamily: cssVar.fontFamilyCode,
    fontSize: '13px',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface ToolPermissionRowProps {
  /** Read-only mode — the caller lacks the manage permission for this connector. */
  disabled?: boolean;
  onPermissionChange: (toolId: string, permission: ConnectorToolPermission) => void;
  tool: ConnectorTool;
}

const ToolPermissionRow = memo<ToolPermissionRowProps>(({ disabled, tool, onPermissionChange }) => {
  const { t } = useTranslation('tool');
  const btnProps = (permission: ConnectorToolPermission) =>
    stylex.props(
      styles.btn,
      tool.permission === permission && styles.btnActive,
      disabled && styles.btnDisabled,
    );

  const handleChange = (permission: ConnectorToolPermission) => {
    if (disabled) return;
    onPermissionChange(tool.id, permission);
  };

  return (
    <div {...stylex.props(styles.row)}>
      <div {...stylex.props(styles.nameCell)}>
        <div {...stylex.props(styles.toolName)}>{tool.toolName}</div>
        {tool.description && (
          <Tooltip mouseEnterDelay={0.5} title={tool.description}>
            <div {...stylex.props(styles.description)}>{tool.description}</div>
          </Tooltip>
        )}
      </div>
      <div
        style={{
          display: 'flex',
          flexShrink: 0,
          gap: 2,
          ...(disabled && { cursor: 'not-allowed', opacity: 0.45 }),
        }}
      >
        <div
          {...btnProps(ConnectorToolPermission.auto)}
          title={t('connector.permission.auto')}
          onClick={() => handleChange(ConnectorToolPermission.auto)}
        >
          <CheckIcon size={ICON_SIZE.sm} />
        </div>
        <div
          {...btnProps(ConnectorToolPermission.needs_approval)}
          title={t('connector.permission.needsApproval')}
          onClick={() => handleChange(ConnectorToolPermission.needs_approval)}
        >
          <HandIcon size={ICON_SIZE.sm} />
        </div>
        <div
          {...btnProps(ConnectorToolPermission.disabled)}
          title={t('connector.permission.disabled')}
          onClick={() => handleChange(ConnectorToolPermission.disabled)}
        >
          <BanIcon size={ICON_SIZE.sm} />
        </div>
      </div>
    </div>
  );
});

ToolPermissionRow.displayName = 'ToolPermissionRow';

export default ToolPermissionRow;
