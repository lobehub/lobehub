'use client';

import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Building2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { useWorkspaceDeviceLinks } from './useWorkspaceDeviceLinks';

const styles = stylex.create({
  card: {
    paddingBlock: 16,
    paddingInline: 20,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  icon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: 32,
    height: 32,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
  },
});

/**
 * Why the personal device list is not the whole story.
 *
 * A workspace device — including one an administrator shared to the workspace —
 * is only listed inside that workspace's device page; the personal page reads
 * the personal pool by design. Without a pointer that reads as a failed share,
 * so this card names the workspaces the caller belongs to and links straight to
 * each one's device page. It renders nothing when the caller has no workspace.
 */
const WorkspaceDevicesHint = memo(() => {
  const { t } = useTranslation('setting');
  const links = useWorkspaceDeviceLinks();
  const navigate = useNavigate();

  if (links.length === 0) return null;

  return (
    <div {...stylex.props(styles.card)}>
      <Flexbox horizontal align={'flex-start'} gap={12}>
        <span {...stylex.props(styles.icon)}>
          <Icon icon={Building2Icon} size={16} />
        </span>
        <Flexbox flex={1} gap={8} style={{ minWidth: 0 }}>
          <Flexbox gap={2}>
            <Text weight={500}>{t('devices.workspaceHint.title')}</Text>
            <Text fontSize={12} type={'secondary'}>
              {t('devices.workspaceHint.desc')}
            </Text>
          </Flexbox>
          <Flexbox horizontal gap={8} wrap={'wrap'}>
            {links.map((link) => (
              <Button key={link.id} onClick={() => navigate(link.path)}>
                {t('devices.workspaceHint.open', { name: link.name })}
              </Button>
            ))}
          </Flexbox>
        </Flexbox>
      </Flexbox>
    </div>
  );
});

WorkspaceDevicesHint.displayName = 'WorkspaceDevicesHint';

export default WorkspaceDevicesHint;
