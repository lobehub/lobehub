'use client';

import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { createDevtools } from '@/store/middleware/createDevtools';
import { expose } from '@/store/middleware/expose';

import { type Store, store } from './action';

export type { State } from './initialState';

const devtools = createDevtools('devicePool');

export const useDevicePoolStore = createWithEqualityFn<Store>()(devtools(store), shallow);

expose('devicePool', useDevicePoolStore);

export const getDevicePoolStoreState = () => useDevicePoolStore.getState();

export { devicePoolSelectors } from './selectors';
