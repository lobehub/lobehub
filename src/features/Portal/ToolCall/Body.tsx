import { getBuiltinPortal } from '@lobechat/builtin-tools/portals';
import { safeParseJSON, safeParsePartialJSON } from '@lobechat/utils/safeParseJSON';
import isEqual from 'fast-deep-equal';
import { useMemo } from 'react';

import { useChatStore } from '@/store/chat';
import { chatPortalSelectors, dbMessageSelectors } from '@/store/chat/selectors';

/** The portal of a tool for a call that may still be written or running. */
const Body = () => {
  const view = useChatStore(chatPortalSelectors.currentToolCall, isEqual);
  const { identifier = '', messageId = '', toolCallId = '' } = view ?? {};
  const call = useChatStore(dbMessageSelectors.getToolCall(messageId, toolCallId), isEqual);
  const source = call?.arguments;
  const args = useMemo(() => safeParsePartialJSON(source) ?? {}, [source]);

  const Render = getBuiltinPortal(identifier);
  if (!Render || !call) return null;

  return (
    <Render
      apiName={call.apiName}
      arguments={args}
      identifier={identifier}
      isArgumentsStreaming={!safeParseJSON(source)}
      messageId={messageId}
      state={call.state}
      streaming={!call.finished}
      toolCallId={toolCallId}
    />
  );
};

export default Body;
