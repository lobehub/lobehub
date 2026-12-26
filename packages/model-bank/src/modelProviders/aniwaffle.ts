import type { ModelProviderCard } from '../types';

/**
 * Text-to-speech only. Requests carry the key as `Authorization: Bearer`; the base URL can
 * point at the Japan region (`https://jp.aniwaffle.com`) instead of the global API.
 * @see https://aniwaffle.com/docs/api-tts
 */
const Aniwaffle: ModelProviderCard = {
  apiKeyUrl: 'https://aniwaffle.com/app/keys',
  chatModels: [],
  description:
    'Aniwaffle offers Waffle, a text-to-speech API for English and Japanese in an expressive anime style, with inline emotion, delivery and sound tags, and native stereo output.',
  id: 'aniwaffle',
  modelsUrl: 'https://aniwaffle.com/docs/models',
  name: 'Aniwaffle',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://aniwaffle.com',
    },
    showAddNewModel: false,
    showChecker: false,
    showModelFetcher: false,
  },
  url: 'https://aniwaffle.com',
};

export default Aniwaffle;
