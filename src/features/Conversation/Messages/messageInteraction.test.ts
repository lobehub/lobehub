import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { LOCAL_MESSAGE_SCOPE } from '@/store/chat/utils/localMessages';

import {
  canUseTextSelectionActions,
  getMessageContextMenuAction,
  getMessageInteractionState,
} from './messageInteraction';

const createMessage = (metadata?: UIChatMessage['metadata']) =>
  ({ id: 'message-1', metadata, role: 'user' }) as UIChatMessage;

describe('getMessageInteractionState', () => {
  it('keeps persisted messages interactive by default', () => {
    expect(getMessageInteractionState(createMessage())).toEqual({
      effectiveDisableEditing: false,
      shouldSuppressContextMenu: false,
    });
  });

  it('retains an explicit editing restriction without suppressing the context menu', () => {
    expect(getMessageInteractionState(createMessage(), true)).toEqual({
      effectiveDisableEditing: true,
      shouldSuppressContextMenu: false,
    });
  });

  it('disables editing and suppresses the context menu for local-only messages', () => {
    expect(getMessageInteractionState(createMessage({ scope: LOCAL_MESSAGE_SCOPE }))).toEqual({
      effectiveDisableEditing: true,
      shouldSuppressContextMenu: true,
    });
  });
});

describe('getMessageContextMenuAction', () => {
  it('leaves message images to the platform menu even on a local-only message', () => {
    const image = document.createElement('img');
    expect(getMessageContextMenuAction(image, false)).toBe('native');
    expect(getMessageContextMenuAction(image, true)).toBe('native');
  });

  it('keeps the usual message menu and local-only restriction for non-image targets', () => {
    const text = document.createElement('span');
    expect(getMessageContextMenuAction(text, false)).toBe('message');
    expect(getMessageContextMenuAction(text, true)).toBe('suppress');
  });
});

describe('canUseTextSelectionActions', () => {
  it.each(['user', 'assistant', 'assistantGroup'])('offers them on a %s message', (role) => {
    expect(canUseTextSelectionActions({ role })).toBe(true);
  });

  it('keeps them off other rows', () => {
    expect(canUseTextSelectionActions({ role: 'tool' })).toBe(false);
    expect(canUseTextSelectionActions({ role: undefined })).toBe(false);
  });

  it('keeps them off while the message is being edited', () => {
    expect(canUseTextSelectionActions({ editing: true, role: 'user' })).toBe(false);
  });

  it('keeps them off where the transcript is read-only', () => {
    expect(canUseTextSelectionActions({ disableEditing: true, role: 'assistant' })).toBe(false);
  });
});
