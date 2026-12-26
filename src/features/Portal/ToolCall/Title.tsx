import { getBuiltinPortalTitle } from '@lobechat/builtin-tools/portals';
import { Flexbox, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';

import PluginAvatar from '@/features/PluginAvatar';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { pluginHelpers, useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';

const Title = () => {
  const view = useChatStore(chatPortalSelectors.currentToolCall, isEqual);
  const { identifier = '', messageId = '', toolCallId } = view ?? {};
  const meta = useToolStore(toolSelectors.getMetaById(identifier), isEqual);

  const CustomTitle = getBuiltinPortalTitle(identifier);
  if (CustomTitle) {
    return <CustomTitle identifier={identifier} messageId={messageId} toolCallId={toolCallId} />;
  }

  return (
    <Flexbox horizontal align={'center'} gap={8}>
      <PluginAvatar identifier={identifier} size={24} />
      <Text ellipsis type={'secondary'}>
        {pluginHelpers.getPluginTitle(meta) ?? identifier}
      </Text>
    </Flexbox>
  );
};

export default Title;
