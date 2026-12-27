import {
  getDefaultModelProviderList,
  LobeBaseProviderCard,
  LobeHubProviderCard,
} from 'model-bank/modelProviders';

const locales: Record<`${string}.description`, string> = {};

// Both mode-specific providers are listed explicitly: the default list holds only one of
// them, and the desktop renderer switches modes after this module loads.
const providers = [LobeHubProviderCard, LobeBaseProviderCard, ...getDefaultModelProviderList()];

providers.forEach((provider) => {
  if (!provider.description) return;
  locales[`${provider.id}.description`] = provider.description;
});

export default locales;
