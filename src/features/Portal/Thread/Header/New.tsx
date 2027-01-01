import { Flexbox, Icon, Switch, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { portalThreadSelectors } from '@/store/chat/selectors';
import { oneLineEllipsis } from '@/styles';
import { ThreadType } from '@/types/topic';

const NewThreadHeader = () => {
  const { t } = useTranslation('thread');

  const [newThreadMode] = useChatStore((s) => [portalThreadSelectors.newThreadMode(s)]);

  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 14, marginInlineStart: 4 }}>
      <Icon icon={GitBranch} />
      <Text ellipsis className={stylex.props(oneLineEllipsis).className}>
        {t('newPortalThread.title')}
      </Text>
      <Flexbox horizontal align={'center'} gap={8}>
        <Switch
          checked={newThreadMode === ThreadType.Continuation}
          size={'small'}
          style={{ marginInlineStart: 12 }}
          onChange={(e) => {
            useChatStore.setState({
              newThreadMode: e ? ThreadType.Continuation : ThreadType.Standalone,
            });
          }}
        />
        {t('newPortalThread.includeContext')}
      </Flexbox>
    </Flexbox>
  );
};

export default NewThreadHeader;
