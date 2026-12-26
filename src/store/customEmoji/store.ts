import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { createDevtools } from '../middleware/createDevtools';
import { expose } from '../middleware/expose';
import { type CustomEmojiState, initialState } from './initialState';

const devtools = createDevtools('customEmoji');

export const useCustomEmojiStore = createWithEqualityFn<CustomEmojiState>()(
  devtools(() => initialState),
  shallow,
);

expose('customEmoji', useCustomEmojiStore);
