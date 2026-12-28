'use client';

import { type StoreApiWithSelector } from '@lobechat/types';
import {
  createContext as createReactContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useContext,
} from 'react';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';
import { createContext } from 'zustand-utils';

import { createDevtools } from '@/store/middleware/createDevtools';

import { type CreateStoreParams, type Store } from './action';
import { createStoreAction } from './action';

export type { Store as ConversationStore, ConversationStore as Store } from './action';
export type { State } from './initialState';
export {
  contextSelectors,
  conversationSelectors,
  dataSelectors,
  inputSelectors,
  messageStateSelectors,
  virtuaListSelectors,
} from './selectors';
export type { RowTail } from './slices/data/selectors';

const devtools = createDevtools('conversation');

export const createStore = (params: CreateStoreParams) =>
  createWithEqualityFn(devtools(createStoreAction(params)), shallow);

const ConversationStorePresenceContext = createReactContext(false);

export const useHasConversationStore = () => useContext(ConversationStorePresenceContext);

const {
  Provider: StoreProvider,
  useStore: useConversationStore,
  useStoreApi: useConversationStoreApi,
} = createContext<StoreApiWithSelector<Store>>();

export const Provider = ({
  children,
  createStore: makeStore,
}: {
  children: ReactNode;
  createStore: () => StoreApiWithSelector<Store>;
}): ReactElement =>
  createElement(StoreProvider, {
    children: createElement(ConversationStorePresenceContext.Provider, { value: true }, children),
    createStore: makeStore,
  });

export { useConversationStore, useConversationStoreApi };
