import { formatSize } from '@lobechat/utils/format';
import { cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar as stylexCssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { LockIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import KnowledgeIcon from '@/components/KnowledgeIcon';
import { buildFilePath, buildLibraryPath } from '@/features/ResourceManager/utils/resourcePath';
import { useInterfaceDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { densityVars } from '@/styles/densityVars';
import { type KnowledgeItem, KnowledgeType } from '@/types/knowledgeBase';

import Actions from './Action';

const styles = stylex.create({
  desc: {
    marginBlockStart: '0 !important',
    marginBlockEnd: '0 !important',
    marginInlineStart: '0 !important',
    marginInlineEnd: '0 !important',
    fontSize: '12px',
    lineHeight: 1.3,
    color: stylexCssVar.colorTextDescription,
  },
  link: {
    overflow: 'hidden',
    color: { 'default': stylexCssVar.colorText, ':hover': stylexCssVar.colorPrimary },
    textDecoration: { 'default': null, ':hover': 'underline' },
  },
  title: {
    marginBlockStart: '0 !important',
    marginBlockEnd: '0 !important',
    marginInlineStart: '0 !important',
    marginInlineEnd: '0 !important',
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: 1.3,
  },
});

interface PluginItemProps extends KnowledgeItem {
  action?: ReactNode;
}

const PluginItem = memo<PluginItemProps>(
  ({
    action,
    id,
    fileType,
    name,
    type,
    description,
    enabled,
    memberRestricted,
    size,
    updatedAt,
    visibility,
  }) => {
    const activeWorkspaceSlug = useActiveWorkspaceSlug();
    const isLibrary = type === KnowledgeType.KnowledgeBase;
    // The name is the way into the library or file, so it opens it in a new tab.
    const detailPath = isLibrary
      ? buildLibraryPath(id, activeWorkspaceSlug)
      : buildFilePath(id, activeWorkspaceSlug);
    // Files carry no description; their size and last change tell similar documents apart.
    const meta = isLibrary
      ? description
      : [
          size ? formatSize(size) : undefined,
          updatedAt ? dayjs(updatedAt).format('YYYY-MM-DD') : undefined,
        ]
          .filter(Boolean)
          .join(' · ');

    const compact = useInterfaceDensity() === 'compact';
    const iconSize = compact ? 28 : 40;

    return (
      <Flexbox
        horizontal
        align={'center'}
        gap={8}
        justify={'space-between'}
        paddingBlock={compact ? 6 : 12}
        paddingInline={16}
        style={{ position: 'relative' }}
      >
        <Flexbox
          horizontal
          align={'center'}
          flex={1}
          gap={8}
          style={{ overflow: 'hidden', position: 'relative' }}
        >
          <KnowledgeIcon
            fileType={fileType}
            locked={memberRestricted}
            name={name}
            size={{ file: iconSize, repo: iconSize }}
            type={type}
          />
          <Flexbox flex={1} gap={4} style={{ overflow: 'hidden', position: 'relative' }}>
            <Flexbox horizontal align={'center'} gap={6} style={{ fontSize: densityVars.fontSize }}>
              {visibility === 'private' && (
                <Icon color={cssVar.colorTextDescription} icon={LockIcon} />
              )}
              <a
                {...stylex.props(styles.link)}
                href={detailPath}
                rel={'noreferrer'}
                target={'_blank'}
                title={name}
              >
                <Text ellipsis className={stylex.props(styles.title).className}>
                  {name}
                </Text>
              </a>
            </Flexbox>
            {meta && (
              <Text ellipsis className={stylex.props(styles.desc).className}>
                {meta}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        {action === undefined ? <Actions enabled={enabled} id={id} type={type} /> : action}
      </Flexbox>
    );
  },
);

export default PluginItem;
